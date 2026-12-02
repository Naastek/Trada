import { useEffect, useState } from 'react'
import { Checkbox } from '@trada/ui/checkbox'
import { Stack } from '@trada/ui/layout'
import { Panel } from '@trada/ui/surfaces'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import type { ToastTone } from '@trada/ui/toast'
import type { BootstrapPayload, ProductRecord } from '../../../shared/types'
import { getProductInternalName } from '../../../shared/productDisplay'
import { requestErrorMessage, requestJson } from '../../api/client'
import { useMasterDataPreferences } from '../../components/masterDataPreferences'
import { PersonalPreferences } from '../../components/PersonalPreferences'
import { AccountsWorkspace } from '../accounts/AccountsWorkspace'

export type PreferencesHubTab = 'personal' | 'favorites' | 'account'

const PREFERENCE_TABS: readonly PreferencesHubTab[] = ['personal', 'favorites', 'account']

function readUrlPreferenceTab(): PreferencesHubTab | null {
  if (typeof window === 'undefined') return null
  const value = new URLSearchParams(window.location.search).get('tab')
  return value && PREFERENCE_TABS.includes(value as PreferencesHubTab) ? (value as PreferencesHubTab) : null
}

function writeUrlPreferenceTab(tab: PreferencesHubTab) {
  if (typeof window === 'undefined') return
  const params = new URLSearchParams(window.location.search)
  if (tab === 'personal') params.delete('tab')
  else params.set('tab', tab)
  const search = params.toString()
  window.history.replaceState(null, '', `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`)
}

function FavoriteProductsPanel({
  bootstrap,
  readOnly,
  onBootstrapChange,
  onToast,
}: {
  bootstrap: BootstrapPayload
  readOnly: boolean
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const [savingId, setSavingId] = useState('')

  const favoriteIds = new Set(bootstrap.currentUser.favoriteProductIds ?? [])
  const products = bootstrap.masterData.products

  async function toggleFavorite(product: ProductRecord, favorite: boolean) {
    if (readOnly) return
    setSavingId(product.id)
    try {
      const result = await requestJson<{ favoriteProductIds: string[] }>(`/api/product-preferences/${encodeURIComponent(product.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ favorite }),
      })
      onBootstrapChange({
        ...bootstrap,
        currentUser: { ...bootstrap.currentUser, favoriteProductIds: result.favoriteProductIds },
      })
    } catch (cause) {
      onToast(requestErrorMessage(cause, '常用产品更新失败。'), 'error')
    } finally {
      setSavingId('')
    }
  }

  return (
    <Panel title="我的常用产品">
      <Stack>
        <DataTable<ProductRecord>
          ariaLabel="我的常用产品"
          rows={products}
          rowKey={(product) => product.id}
          stickyFirstColumn
          tableId="formdesk.favorite_products"
          viewMode="compact"
          viewportClassName="settings-table-viewport"
          emptyTitle="没有匹配的产品"
          emptyMessage="请调整搜索关键词后重试。"
          columns={[
            {
              key: 'product',
              title: 'Folio 产品',
              width: 'wide-content',
              required: true,
              getValue: (product) => getProductInternalName(product),
              render: (product) => getProductInternalName(product),
            },
            {
              key: 'alias',
              title: '单据简称',
              width: 'content',
              getValue: (product) => product.aliasName || '',
              render: (product) => product.aliasName || '—',
            },
            {
              key: 'unit',
              title: '单据单位',
              width: 'status',
              filterType: 'enum',
              getValue: (product) => product.unit || '箱',
              render: (product) => product.unit || '箱',
            },
            {
              key: 'favorite',
              title: '我的常用',
              width: 'compact-control',
              filterType: 'enum',
              getValue: (product) => (favoriteIds.has(product.id) ? '已收藏' : '未收藏'),
              render: (product) => (
                <Checkbox
                  ariaLabel={`收藏 ${product.officialName}`}
                  checked={favoriteIds.has(product.id)}
                  disabled={readOnly || savingId === product.id}
                  onCheckedChange={(checked) => void toggleFavorite(product, checked)}
                />
              ),
            },
          ] satisfies DataTableColumn<ProductRecord>[]}
        />
      </Stack>
    </Panel>
  )
}

export function PreferencesHubWorkspace({
  bootstrap,
  initialTab,
  onBootstrapChange,
  onToast,
}: {
  bootstrap: BootstrapPayload
  initialTab?: PreferencesHubTab
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const { readOnly } = useMasterDataPreferences()

  const options: Array<{ value: PreferencesHubTab; label: string }> = [
    { value: 'personal', label: '默认我方主体与显示' },
    { value: 'favorites', label: '常用产品' },
    { value: 'account', label: '个人签名' },
  ]

  const [tab, setTab] = useState<PreferencesHubTab>(() => {
    const requested = initialTab ?? readUrlPreferenceTab()
    return requested && options.some((item) => item.value === requested) ? requested : 'personal'
  })

  useEffect(() => {
    if (initialTab && options.some((item) => item.value === initialTab)) {
      setTab(initialTab)
      writeUrlPreferenceTab(initialTab)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab])

  const activeTab = options.some((item) => item.value === tab) ? tab : 'personal'

  function handleTabChange(next: string) {
    const resolved = next as PreferencesHubTab
    setTab(resolved)
    writeUrlPreferenceTab(resolved)
  }

  return (
    <WorkspaceTabsPage
      title="偏好设置"
      label="偏好设置分区"
      options={options}
      value={activeTab}
      onChange={handleTabChange}
    >
      {activeTab === 'personal' ? (
        <PersonalPreferences embedded key={bootstrap.currentUser.id} bootstrap={bootstrap} onBootstrapChange={onBootstrapChange} />
      ) : null}
      {activeTab === 'favorites' ? (
        <FavoriteProductsPanel
          bootstrap={bootstrap}
          readOnly={Boolean(readOnly)}
          onBootstrapChange={onBootstrapChange}
          onToast={onToast}
        />
      ) : null}
      {activeTab === 'account' ? (
        <AccountsWorkspace embedded bootstrap={bootstrap} onBootstrapChange={onBootstrapChange} onToast={onToast} />
      ) : null}
    </WorkspaceTabsPage>
  )
}
