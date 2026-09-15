import { useDeferredValue, useMemo, useState, type KeyboardEvent } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { Panel } from '@trada/ui/surfaces'
import type { Bootstrap } from '../api'
import type { Selection } from '../App' // type-only import avoids runtime cycle with App default export
import { useDeleteResolution } from '../deleteContext'
import { FOLIO_SECTIONS, FOLIO_STATUS_SCOPES } from './constants'
import { DataSyncStatus, dataFreshnessTime } from '@trada/ui/freshness'
import {
  FolioCategoriesTable,
  FolioCustomerGroupsTable,
  FolioEntitiesTable,
  FolioPartiesTable,
  FolioProductsTable,
} from './FolioSectionTables'
import { nextFolioSort } from './folioTableControls'
import type { FolioSection, FolioSortState, FolioStatusScope } from './types'
import './folio.css'

export type { FolioSection }

const CREATE_ACTIONS: Partial<Record<FolioSection, { label: string; selection: Selection }>> = {
  entities: { label: '新增主体', selection: { kind: 'ownEntity' } },
  customerGroups: { label: '新增客户集团', selection: { kind: 'customerGroup' } },
  parties: { label: '新增往来单位', selection: { kind: 'party' } },
  categories: { label: '新增品类', selection: { kind: 'category' } },
  products: { label: '新增产品', selection: { kind: 'product' } },
}

export function FolioShell({
  boot,
  section,
  onSectionChange,
  onOpen,
  onReload,
  lastLoadedAt,
  reloadError,
  reloading,
  workflowOpen = false,
}: {
  boot: Bootstrap
  section: FolioSection
  onSectionChange: (section: FolioSection) => void
  onOpen: (selection: Selection) => void
  onReload: () => void
  lastLoadedAt: Date | null
  reloadError: string
  reloading: boolean
  workflowOpen?: boolean
}) {
  const [query, setQuery] = useState('')
  const [statusScope, setStatusScope] = useState<FolioStatusScope>('all')
  const [sort, setSort] = useState<FolioSortState | null>({ field: 'name', direction: 'asc' })
  const deferredQuery = useDeferredValue(query)
  const openDelete = useDeleteResolution()
  const deletingId = ''
  const sectionConfig = FOLIO_SECTIONS.find((item) => item.value === section)!
  const counts = useMemo(() => ({
    entities: boot.ownEntities.length,
    customerGroups: boot.customerGroups.length,
    parties: boot.parties.length,
    categories: boot.categories.length,
    products: boot.products.length,
  }), [boot])
  const createAction = CREATE_ACTIONS[section]
  const canCreate = section === 'customerGroups'
    ? boot.capabilities.createCustomers
    : section === 'parties'
      ? boot.capabilities.createParties
      : section === 'products'
        ? boot.capabilities.createProducts
        : boot.capabilities.manageMasterData
  const selectSection = (value: FolioSection) => {
    onSectionChange(value)
    setQuery('')
    setStatusScope('all')
    setSort({ field: 'name', direction: 'asc' })
  }

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, value: FolioSection) => {
    const current = FOLIO_SECTIONS.findIndex((item) => item.value === value)
    const target = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? FOLIO_SECTIONS.length - 1
        : event.key === 'ArrowDown'
          ? (current + 1) % FOLIO_SECTIONS.length
          : event.key === 'ArrowUp'
            ? (current - 1 + FOLIO_SECTIONS.length) % FOLIO_SECTIONS.length
            : -1
    if (target < 0) return
    event.preventDefault()
    const next = FOLIO_SECTIONS[target]!.value
    selectSection(next)
    document.getElementById(`folio-section-tab-${next}`)?.focus()
  }

  const deleteMasterData = (kind: FolioSection, id: string, name: string) => openDelete({ kind, id, name })

  const table = (() => {
    const shared = {
      boot,
      query: deferredQuery,
      statusScope,
      deletingId,
      onSort: (field: string) => setSort((current) => nextFolioSort(current, field)),
    }
    if (section === 'entities') {
      return (
        <FolioEntitiesTable
          {...shared}
          rows={boot.ownEntities}
          sort={sort as FolioSortState<'name' | 'shortName' | 'status'> | null}
          onDelete={(row) => void deleteMasterData('entities', row.id, row.name)}
          onEdit={(row) => onOpen({ kind: 'ownEntityEdit', ownEntity: row })}
        />
      )
    }
    if (section === 'customerGroups') {
      return (
        <FolioCustomerGroupsTable
          {...shared}
          rows={boot.customerGroups}
          sort={sort as FolioSortState<'name' | 'parties' | 'deals' | 'status'> | null}
          onDelete={(row) => void deleteMasterData('customerGroups', row.id, row.name)}
          onEdit={(row) => onOpen({ kind: 'customerGroupEdit', customerGroup: row })}
        />
      )
    }
    if (section === 'parties') {
      return (
        <FolioPartiesTable
          {...shared}
          rows={boot.parties}
          sort={sort as FolioSortState<'name' | 'roles' | 'group' | 'status'> | null}
          onDelete={(row) => void deleteMasterData('parties', row.id, row.name)}
          onEdit={(row) => onOpen({ kind: 'partyEdit', party: row })}
        />
      )
    }
    if (section === 'categories') {
      return (
        <FolioCategoriesTable
          {...shared}
          rows={boot.categories}
          sort={sort as FolioSortState<'name' | 'products' | 'deals' | 'status'> | null}
          onDelete={(row) => void deleteMasterData('categories', row.id, row.name)}
          onEdit={(row) => onOpen({ kind: 'categoryEdit', category: row })}
        />
      )
    }
    return (
      <FolioProductsTable
        {...shared}
        rows={boot.products}
        sort={sort as FolioSortState<'code' | 'name' | 'category' | 'status'> | null}
        onDelete={(row) => void deleteMasterData('products', row.id, row.name)}
        onEdit={(row) => onOpen({ kind: 'productEdit', product: row })}
      />
    )
  })()

  return (
    <section aria-label="资料中心" className="folio-workspace">
      <h2 className="sr-only">资料中心</h2>
      <nav aria-label="资料分类" className="folio-sidebar" role="tablist">
        {FOLIO_SECTIONS.map((item) => (
          <button
            key={item.value}
            id={`folio-section-tab-${item.value}`}
            aria-controls={`folio-section-panel-${item.value}`}
            aria-selected={section === item.value}
            className={section === item.value ? 'is-active' : ''}
            role="tab"
            tabIndex={section === item.value ? 0 : -1}
            type="button"
            onClick={() => selectSection(item.value)}
            onKeyDown={(event) => onTabKeyDown(event, item.value)}
          >
            <span>{item.tabLabel}</span>
            <span className="folio-sidebar__count">{counts[item.value]}</span>
          </button>
        ))}
      </nav>
      <div
        aria-labelledby={`folio-section-tab-${section}`}
        className="folio-main"
        id={`folio-section-panel-${section}`}
        role="tabpanel"
      >
        <div className="folio-toolbar">
          <div className="folio-toolbar__start">
            <DataSyncStatus
              detailsSuspended={workflowOpen}
              description={reloadError
                ? `资料数据：最近加载失败（北京时间）。${reloadError}`
                : lastLoadedAt
                  ? `资料数据：Richer 资料中心最近成功加载 ${dataFreshnessTime(lastLoadedAt)}（北京时间）。`
                  : '资料数据：等待首次加载（北京时间）。'}
              error={reloadError}
              lastSyncedAt={lastLoadedAt}
              loading={reloading}
              retryLabel="重新加载资料"
              statusLabel="资料读取状态"
              onRetry={onReload}
            />
            <div aria-label="状态筛选" className="folio-scope-pills" role="group">
              {FOLIO_STATUS_SCOPES.map((item) => (
                <button
                  key={item.value}
                  aria-pressed={statusScope === item.value}
                  className={statusScope === item.value ? 'is-active' : ''}
                  type="button"
                  onClick={() => setStatusScope(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
          <div className="folio-toolbar__end">
            <SearchField
              ariaLabel={`搜索${sectionConfig.tableLabel}`}
              className="folio-toolbar__search"
              placeholder={`搜索${sectionConfig.tableLabel}`}
              value={query}
              onValueChange={setQuery}
            />
            {canCreate && createAction ? (
              <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen(createAction.selection)}>
                {createAction.label}
              </Button>
            ) : null}
          </div>
        </div>
        <Panel title={sectionConfig.label} titleHint={sectionConfig.titleHint}>
          {table}
        </Panel>
      </div>
    </section>
  )
}
