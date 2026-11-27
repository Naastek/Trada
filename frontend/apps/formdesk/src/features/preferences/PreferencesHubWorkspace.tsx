import { useEffect, useState } from 'react'
import { Checkbox } from '@trada/ui/checkbox'
import { SearchField } from '@trada/ui/form'
import { Stack } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { Panel } from '@trada/ui/surfaces'
import { DataTableColumnGroup, TableEmptyState, TableToolbar, type DataTableColumnSpec } from '@trada/ui/table'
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

const FAVORITE_PRODUCT_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'product', width: 'wide-content' },
  { key: 'alias', width: 'content' },
  { key: 'unit', width: 'status' },
  { key: 'favorite', width: 'compact-control' },
]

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
  const [productQuery, setProductQuery] = useState('')

  const favoriteIds = new Set(bootstrap.currentUser.favoriteProductIds ?? [])
  const filteredProducts = bootstrap.masterData.products.filter((product) => {
    const q = productQuery.trim().toLowerCase()
    if (!q) return true
    return getProductInternalName(product).toLowerCase().includes(q)
      || (product.aliasName || '').toLowerCase().includes(q)
      || (product.unit || '').toLowerCase().includes(q)
  })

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
        <TableToolbar
          label="筛选常用产品"
          summary={`当前 ${filteredProducts.length} 个`}
          onReset={productQuery.trim() ? () => setProductQuery('') : undefined}
        >
          <SearchField
            ariaLabel="搜索常用产品"
            clearable
            placeholder="搜索产品名称、单据简称或单位"
            size="compact"
            value={productQuery}
            onValueChange={setProductQuery}
          />
        </TableToolbar>
        <ScrollArea className="trada-table-scroll-area" viewportClassName="table-viewport settings-table-viewport">
          <table className="trada-data-table data-table">
            <DataTableColumnGroup columns={FAVORITE_PRODUCT_COLUMNS} stickyFirstColumn />
            <thead>
              <tr>
                <th>Folio 产品</th>
                <th>单据简称</th>
                <th>单据单位</th>
                <th>我的常用</th>
              </tr>
            </thead>
            <tbody>
              {filteredProducts.length === 0 ? (
                <TableEmptyState colSpan={4} title="没有匹配的产品" message="请调整搜索关键词后重试。" />
              ) : filteredProducts.map((product) => (
                <tr key={product.id}>
                  <td>{getProductInternalName(product)}</td>
                  <td>{product.aliasName || '—'}</td>
                  <td>{product.unit || '箱'}</td>
                  <td>
                    <Checkbox
                      ariaLabel={`收藏 ${product.officialName}`}
                      checked={favoriteIds.has(product.id)}
                      disabled={readOnly || savingId === product.id}
                      onCheckedChange={(checked) => void toggleFavorite(product, checked)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollArea>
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
