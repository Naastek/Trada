import { Trash2 } from 'lucide-react'
import { TextAction } from '@trada/ui/controls'
import { TableActions } from '@trada/ui/layout'
import type { Bootstrap, Category, CustomerGroup, OwnEntity, Party, Product } from '../api'
import { FolioTable } from './FolioTable'
import { FolioTruncatedText } from './FolioTruncatedText'
import { compareLocaleStrings, matchesSearchQuery, matchesStatusScope } from './folioTableControls'
import type { FolioSortState, FolioStatusScope } from './types'

const PARTY_ROLE_LABELS = { customer: '客户', supplier: '供应商', carrier: '物流商' } as const

function StatusPill({ active }: { active: boolean }) {
  return <span className={`folio-status ${active ? 'folio-status--active' : 'folio-status--inactive'}`}>{active ? '启用' : '停用'}</span>
}

function MasterRowActions({
  deleting,
  onEdit,
  onDelete,
}: {
  deleting: boolean
  onEdit: () => void
  onDelete: () => void
}) {
  return (
    <div className="folio-row-actions">
      <TableActions>
      <TextAction disabled={deleting} onClick={onEdit}>编辑</TextAction>
      <TextAction danger disabled={deleting} icon={<Trash2 size={14} />} onClick={onDelete}>
        {deleting ? '正在删除…' : '删除'}
      </TextAction>
      </TableActions>
    </div>
  )
}

function sortRows<T extends { status: 'active' | 'inactive' }>(
  rows: T[],
  sort: FolioSortState<string> | null,
  accessors: Record<string, (row: T) => string | number>,
): T[] {
  if (!sort) return rows
  const accessor = accessors[sort.field]
  if (!accessor) return rows
  const direction = sort.direction === 'asc' ? 1 : -1
  return rows.slice().sort((left, right) => {
    const leftValue = accessor(left)
    const rightValue = accessor(right)
    if (typeof leftValue === 'number' && typeof rightValue === 'number') {
      return (leftValue - rightValue) * direction
    }
    return compareLocaleStrings(String(leftValue), String(rightValue)) * direction
  })
}

export function FolioEntitiesTable({
  boot,
  rows,
  query,
  statusScope,
  sort,
  onSort,
  onEdit,
  onDelete,
  deletingId,
}: {
  boot: Bootstrap
  rows: OwnEntity[]
  query: string
  statusScope: FolioStatusScope
  sort: FolioSortState<'name' | 'shortName' | 'status'> | null
  onSort: (field: 'name' | 'shortName' | 'status') => void
  onEdit: (row: OwnEntity) => void
  onDelete: (row: OwnEntity) => void
  deletingId: string
}) {
  const filtered = sortRows(
    rows.filter((row) => matchesSearchQuery(query, row.name, row.shortName, row.taxId) && matchesStatusScope(row, statusScope)),
    sort,
    {
      name: (row) => row.name,
      shortName: (row) => row.shortName ?? '',
      status: (row) => row.status,
    },
  )
  const canManage = boot.capabilities.manageMasterData

  return (
    <FolioTable
      columnSpecs={[
        { key: 'name', width: 'wide-content' },
        { key: 'shortName', width: 'content' },
        { key: 'taxId', width: 'content' },
        { key: 'status', width: 'status' },
        { key: 'actions', width: 'wide-actions' },
      ]}
      columns={[
        { key: 'name', title: '主体名称', width: 'wide-content', sortField: 'name', render: () => null },
        { key: 'shortName', title: '简称', width: 'content', sortField: 'shortName', render: () => null },
        { key: 'taxId', title: '税号', width: 'content', render: () => null },
        { key: 'status', title: '状态', width: 'status', sortField: 'status', render: () => null },
        { key: 'actions', title: '操作', width: 'wide-actions', render: () => null },
      ]}
      emptyMessage="新增参与采销或结算的我方公司。"
      emptyTitle="暂无自有主体"
      label="自有主体"
      rows={filtered.map((row) => ({
        id: row.id,
        cells: [
          <strong><FolioTruncatedText>{row.name}</FolioTruncatedText></strong>,
          <FolioTruncatedText>{row.shortName || '—'}</FolioTruncatedText>,
          <FolioTruncatedText>{row.taxId || '—'}</FolioTruncatedText>,
          <StatusPill active={row.status === 'active'} />,
          canManage
            ? <MasterRowActions deleting={deletingId === row.id} onDelete={() => onDelete(row)} onEdit={() => onEdit(row)} />
            : <span className="richer-cell-muted">只读</span>,
        ],
      }))}
      rowLabel={(id) => filtered.find((row) => row.id === id)?.name ?? '主体记录'}
      sort={sort}
      onRowClick={canManage ? (id) => {
        const row = filtered.find((entry) => entry.id === id)
        if (row) onEdit(row)
      } : undefined}
      onSort={(field) => onSort(field)}
    />
  )
}

export function FolioCustomerGroupsTable({
  boot,
  rows,
  query,
  statusScope,
  sort,
  onSort,
  onEdit,
  onDelete,
  deletingId,
}: {
  boot: Bootstrap
  rows: CustomerGroup[]
  query: string
  statusScope: FolioStatusScope
  sort: FolioSortState<'name' | 'parties' | 'deals' | 'status'> | null
  onSort: (field: 'name' | 'parties' | 'deals' | 'status') => void
  onEdit: (row: CustomerGroup) => void
  onDelete: (row: CustomerGroup) => void
  deletingId: string
}) {
  const filtered = sortRows(
    rows.filter((row) => matchesSearchQuery(query, row.name) && matchesStatusScope(row, statusScope)),
    sort,
    {
      name: (row) => row.name,
      parties: (row) => boot.parties.filter((party) => party.customerGroupId === row.id).length,
      deals: (row) => boot.deals.filter((deal) => deal.customerGroupId === row.id && deal.status === 'active').length,
      status: (row) => row.status,
    },
  )
  const canManage = boot.capabilities.manageMasterData

  return (
    <FolioTable
      columnSpecs={[
        { key: 'name', width: 'wide-content' },
        { key: 'parties', width: 'quantity' },
        { key: 'deals', width: 'quantity' },
        { key: 'status', width: 'status' },
        { key: 'actions', width: 'wide-actions' },
      ]}
      columns={[
        { key: 'name', title: '集团名称', width: 'wide-content', sortField: 'name', render: () => null },
        { key: 'parties', title: '往来单位', width: 'quantity', sortField: 'parties', render: () => null },
        { key: 'deals', title: '进行中业务', width: 'quantity', sortField: 'deals', render: () => null },
        { key: 'status', title: '状态', width: 'status', sortField: 'status', render: () => null },
        { key: 'actions', title: '操作', width: 'wide-actions', render: () => null },
      ]}
      emptyMessage="先新增集团，再归入客户往来单位。"
      emptyTitle="暂无往来集团"
      label="客户集团"
      rows={filtered.map((row) => ({
        id: row.id,
        cells: [
          <strong><FolioTruncatedText>{row.name}</FolioTruncatedText></strong>,
          `${boot.parties.filter((party) => party.customerGroupId === row.id).length} 个`,
          `${boot.deals.filter((deal) => deal.customerGroupId === row.id && deal.status === 'active').length} 笔`,
          <StatusPill active={row.status === 'active'} />,
          canManage
            ? <MasterRowActions deleting={deletingId === row.id} onDelete={() => onDelete(row)} onEdit={() => onEdit(row)} />
            : <span className="richer-cell-muted">只读</span>,
        ],
      }))}
      rowLabel={(id) => filtered.find((row) => row.id === id)?.name ?? '往来集团记录'}
      sort={sort}
      onRowClick={canManage ? (id) => {
        const row = filtered.find((entry) => entry.id === id)
        if (row) onEdit(row)
      } : undefined}
      onSort={(field) => onSort(field)}
    />
  )
}

export function FolioPartiesTable({
  boot,
  rows,
  query,
  statusScope,
  sort,
  onSort,
  onEdit,
  onDelete,
  deletingId,
}: {
  boot: Bootstrap
  rows: Party[]
  query: string
  statusScope: FolioStatusScope
  sort: FolioSortState<'name' | 'roles' | 'group' | 'status'> | null
  onSort: (field: 'name' | 'roles' | 'group' | 'status') => void
  onEdit: (row: Party) => void
  onDelete: (row: Party) => void
  deletingId: string
}) {
  const filtered = sortRows(
    rows.filter((row) => matchesSearchQuery(query, row.name, row.taxId, row.contactName, row.customerGroupName) && matchesStatusScope(row, statusScope)),
    sort,
    {
      name: (row) => row.name,
      roles: (row) => row.roles.map((role) => PARTY_ROLE_LABELS[role]).join('、'),
      group: (row) => row.customerGroupName ?? '',
      status: (row) => row.status,
    },
  )
  const canManage = boot.capabilities.manageMasterData

  return (
    <FolioTable
      columnSpecs={[
        { key: 'name', width: 'wide-content' },
        { key: 'roles', width: 'content' },
        { key: 'group', width: 'wide-content' },
        { key: 'contact', width: 'content' },
        { key: 'status', width: 'status' },
        { key: 'actions', width: 'wide-actions' },
      ]}
      columns={[
        { key: 'name', title: '名称 / 税号', width: 'wide-content', sortField: 'name', render: () => null },
        { key: 'roles', title: '角色', width: 'content', sortField: 'roles', render: () => null },
        { key: 'group', title: '往来集团', width: 'wide-content', sortField: 'group', render: () => null },
        { key: 'contact', title: '联系人', width: 'content', render: () => null },
        { key: 'status', title: '状态', width: 'status', sortField: 'status', render: () => null },
        { key: 'actions', title: '操作', width: 'wide-actions', render: () => null },
      ]}
      emptyMessage="新增客户、供应商或物流商。"
      emptyTitle="暂无往来单位"
      label="往来单位"
      rows={filtered.map((row) => ({
        id: row.id,
        cells: [
          <div className="folio-cell-stack">
            <strong><FolioTruncatedText>{row.name}</FolioTruncatedText></strong>
            <span className="richer-cell-muted"><FolioTruncatedText>{row.taxId || '未填写税号'}</FolioTruncatedText></span>
          </div>,
          row.roles.map((role) => PARTY_ROLE_LABELS[role]).join('、'),
          <FolioTruncatedText>{row.roles.includes('customer') ? row.customerGroupName || '未归组' : '—'}</FolioTruncatedText>,
          row.contactName || '—',
          <StatusPill active={row.status === 'active'} />,
          canManage
            ? <MasterRowActions deleting={deletingId === row.id} onDelete={() => onDelete(row)} onEdit={() => onEdit(row)} />
            : <span className="richer-cell-muted">只读</span>,
        ],
      }))}
      rowLabel={(id) => filtered.find((row) => row.id === id)?.name ?? '往来单位记录'}
      sort={sort}
      onRowClick={canManage ? (id) => {
        const row = filtered.find((entry) => entry.id === id)
        if (row) onEdit(row)
      } : undefined}
      onSort={(field) => onSort(field)}
    />
  )
}

export function FolioCategoriesTable({
  boot,
  rows,
  query,
  statusScope,
  sort,
  onSort,
  onEdit,
  onDelete,
  deletingId,
}: {
  boot: Bootstrap
  rows: Category[]
  query: string
  statusScope: FolioStatusScope
  sort: FolioSortState<'name' | 'products' | 'deals' | 'status'> | null
  onSort: (field: 'name' | 'products' | 'deals' | 'status') => void
  onEdit: (row: Category) => void
  onDelete: (row: Category) => void
  deletingId: string
}) {
  const filtered = sortRows(
    rows.filter((row) => matchesSearchQuery(query, row.name) && matchesStatusScope(row, statusScope)),
    sort,
    {
      name: (row) => row.name,
      products: (row) => boot.products.filter((product) => product.categoryId === row.id).length,
      deals: (row) => boot.deals.filter((deal) => deal.category === row.name).length,
      status: (row) => row.status,
    },
  )
  const canManage = boot.capabilities.manageMasterData

  return (
    <FolioTable
      columnSpecs={[
        { key: 'name', width: 'wide-content' },
        { key: 'products', width: 'quantity' },
        { key: 'deals', width: 'quantity' },
        { key: 'status', width: 'status' },
        { key: 'actions', width: 'wide-actions' },
      ]}
      columns={[
        { key: 'name', title: '品类名称', width: 'wide-content', sortField: 'name', render: () => null },
        { key: 'products', title: '产品数量', width: 'quantity', sortField: 'products', render: () => null },
        { key: 'deals', title: '业务数量', width: 'quantity', sortField: 'deals', render: () => null },
        { key: 'status', title: '状态', width: 'status', sortField: 'status', render: () => null },
        { key: 'actions', title: '操作', width: 'wide-actions', render: () => null },
      ]}
      emptyMessage="先新增品类，再新增产品。"
      emptyTitle="暂无品类"
      label="品类"
      rows={filtered.map((row) => ({
        id: row.id,
        cells: [
          <strong><FolioTruncatedText>{row.name}</FolioTruncatedText></strong>,
          boot.products.filter((product) => product.categoryId === row.id).length,
          boot.deals.filter((deal) => deal.category === row.name).length,
          <StatusPill active={row.status === 'active'} />,
          canManage
            ? <MasterRowActions deleting={deletingId === row.id} onDelete={() => onDelete(row)} onEdit={() => onEdit(row)} />
            : <span className="richer-cell-muted">只读</span>,
        ],
      }))}
      rowLabel={(id) => filtered.find((row) => row.id === id)?.name ?? '品类记录'}
      sort={sort}
      onRowClick={canManage ? (id) => {
        const row = filtered.find((entry) => entry.id === id)
        if (row) onEdit(row)
      } : undefined}
      onSort={(field) => onSort(field)}
    />
  )
}

export function FolioProductsTable({
  boot,
  rows,
  query,
  statusScope,
  sort,
  onSort,
  onEdit,
  onDelete,
  deletingId,
}: {
  boot: Bootstrap
  rows: Product[]
  query: string
  statusScope: FolioStatusScope
  sort: FolioSortState<'code' | 'name' | 'category' | 'status'> | null
  onSort: (field: 'code' | 'name' | 'category' | 'status') => void
  onEdit: (row: Product) => void
  onDelete: (row: Product) => void
  deletingId: string
}) {
  const filtered = sortRows(
    rows.filter((row) => matchesSearchQuery(
      query,
      row.code,
      row.name,
      row.specification,
      boot.categories.find((category) => category.id === row.categoryId)?.name,
    ) && matchesStatusScope(row, statusScope)),
    sort,
    {
      code: (row) => row.code,
      name: (row) => row.name,
      category: (row) => boot.categories.find((category) => category.id === row.categoryId)?.name ?? '',
      status: (row) => row.status,
    },
  )
  const canManage = boot.capabilities.manageMasterData

  return (
    <FolioTable
      columnSpecs={[
        { key: 'code', width: 'content' },
        { key: 'name', width: 'wide-content' },
        { key: 'category', width: 'content' },
        { key: 'spec', width: 'content' },
        { key: 'status', width: 'status' },
        { key: 'actions', width: 'wide-actions' },
      ]}
      columns={[
        { key: 'code', title: '产品编码', width: 'content', sortField: 'code', render: () => null },
        { key: 'name', title: '品名', width: 'wide-content', sortField: 'name', render: () => null },
        { key: 'category', title: '品类', width: 'content', sortField: 'category', render: () => null },
        { key: 'spec', title: '规格', width: 'content', render: () => null },
        { key: 'status', title: '状态', width: 'status', sortField: 'status', render: () => null },
        { key: 'actions', title: '操作', width: 'wide-actions', render: () => null },
      ]}
      emptyMessage="新增产品并关联品类。"
      emptyTitle="暂无产品信息"
      label="产品信息"
      rows={filtered.map((row) => ({
        id: row.id,
        cells: [
          <strong><FolioTruncatedText>{row.code}</FolioTruncatedText></strong>,
          <FolioTruncatedText>{row.name}</FolioTruncatedText>,
          <FolioTruncatedText>{boot.categories.find((category) => category.id === row.categoryId)?.name ?? '—'}</FolioTruncatedText>,
          <FolioTruncatedText>{row.specification || '—'}</FolioTruncatedText>,
          <StatusPill active={row.status === 'active'} />,
          canManage
            ? <MasterRowActions deleting={deletingId === row.id} onDelete={() => onDelete(row)} onEdit={() => onEdit(row)} />
            : <span className="richer-cell-muted">只读</span>,
        ],
      }))}
      rowLabel={(id) => filtered.find((row) => row.id === id)?.name ?? '产品记录'}
      sort={sort}
      onRowClick={canManage ? (id) => {
        const row = filtered.find((entry) => entry.id === id)
        if (row) onEdit(row)
      } : undefined}
      onSort={(field) => onSort(field)}
    />
  )
}
