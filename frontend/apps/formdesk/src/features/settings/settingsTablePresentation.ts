import type { ContractRecord } from '../../../shared/types'
import type { MasterDataSettingsPanel } from '../../workspaceModel'

export type DataTableColumnKind =
  | 'customer'
  | 'name'
  | 'short-name'
  | 'company'
  | 'assignees'
  | 'alias'
  | 'spec'
  | 'unit'
  | 'requirement'
  | 'contract-number'
  | 'contract-type'
  | 'date'
  | 'description'
  | 'destination'
  | 'receiver'
  | 'phone'
  | 'address'
  | 'username'
  | 'role'
  | 'signature'
  | 'permissions'
  | 'code'
  | 'group'
  | 'region'
  | 'status'
  | 'type'
  | 'roles'
  | 'tax'
  | 'actions'

export type DataTableColumn = { label: string; kind: DataTableColumnKind; nowrap?: boolean }

export function tableColumnClassName(block: string, column: DataTableColumn): string {
  return `${block}__col ${block}__col--${column.kind}`
}

export function tableCellClassName(column: DataTableColumn, extraClassName = ''): string | undefined {
  const classNames = [
    extraClassName,
    column.nowrap ? 'data-table__cell--nowrap' : '',
    column.kind === 'actions' ? 'data-table__cell--actions' : '',
  ].filter(Boolean)

  return classNames.length ? classNames.join(' ') : undefined
}

export function contractTypeLabel(type: ContractRecord['contractType']): string {
  if (type === 'upstream') return '上游采购'
  if (type === 'downstream') return '下游销售'
  return '通用'
}

export const settingsTableColumns: Record<MasterDataSettingsPanel, DataTableColumn[]> = {
  customers: [
    { label: 'Folio 资料编号', kind: 'code', nowrap: true },
    { label: '主体名称', kind: 'name' },
    { label: '主体用途', kind: 'roles' },
    { label: '简称', kind: 'short-name' },
    { label: '往来角色', kind: 'roles' },
    { label: '资料状态', kind: 'status', nowrap: true },
    { label: '默认提货抬头', kind: 'company' },
    { label: '默认送货抬头', kind: 'company' },
    { label: '负责用户', kind: 'assignees' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  serviceCompanies: [
    { label: 'Folio 资料编号', kind: 'code', nowrap: true },
    { label: '全名', kind: 'name' },
    { label: '简称', kind: 'short-name' },
    { label: '主体用途', kind: 'roles' },
    { label: '所属集团', kind: 'group' },
    { label: '税号', kind: 'tax' },
    { label: '登记地址', kind: 'address' },
    { label: '资料状态', kind: 'status', nowrap: true },
    { label: '可见用户', kind: 'assignees' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  upstreamCompanies: [
    { label: 'Folio 资料编号', kind: 'code', nowrap: true },
    { label: '全名', kind: 'name' },
    { label: '简称', kind: 'short-name' },
    { label: '主体用途', kind: 'roles' },
    { label: '所属集团', kind: 'group' },
    { label: '税号', kind: 'tax' },
    { label: '登记地址', kind: 'address' },
    { label: '资料状态', kind: 'status', nowrap: true },
    { label: '往来角色', kind: 'roles' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  products: [
    { label: 'Folio 资料编号', kind: 'code', nowrap: true },
    { label: '产品名称', kind: 'name' },
    { label: '品牌', kind: 'alias' },
    { label: '规格名称', kind: 'spec' },
    { label: '资料状态', kind: 'status', nowrap: true },
    { label: '我的常用', kind: 'assignees', nowrap: true },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  contracts: [
    { label: '绑定客户', kind: 'customer' },
    { label: '合同编号', kind: 'contract-number', nowrap: true },
    { label: '合同类型', kind: 'contract-type', nowrap: true },
    { label: '添加日期', kind: 'date', nowrap: true },
    { label: '说明', kind: 'description' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
  warehouses: [
    { label: 'Folio 资料编号', kind: 'code', nowrap: true },
    { label: '仓库名称', kind: 'name' },
    { label: '所属集团', kind: 'group' },
    { label: '所在地区', kind: 'region' },
    { label: '详细地址', kind: 'address' },
    { label: '联系人', kind: 'receiver' },
    { label: '联系电话', kind: 'phone', nowrap: true },
    { label: '资料状态', kind: 'status', nowrap: true },
    { label: '服务客户', kind: 'customer' },
    { label: '操作', kind: 'actions', nowrap: true },
  ],
}

export const settingsTableEmptyCopy: Record<MasterDataSettingsPanel, { title: string; message: string }> = {
  customers: { title: '暂无往来主体', message: 'Folio 中的有效资料会自动同步，使用范围由账号权限决定。' },
  serviceCompanies: { title: '暂无我方主体', message: 'Folio 中的有效资料会自动同步，使用范围由账号权限决定。' },
  upstreamCompanies: { title: '暂无上游主体', message: 'Folio 中的有效资料会自动同步，使用范围由账号权限决定。' },
  products: { title: '暂无产品', message: '新增产品后会显示在这里。' },
  contracts: { title: '暂无合同', message: '新增合同后会显示在这里。' },
  warehouses: { title: '暂无仓库', message: '新增仓库后会显示在这里。' },
}

export function recordActionLabel(resource: MasterDataSettingsPanel): string {
  if (resource === 'customers') return '往来主体'
  if (resource === 'serviceCompanies') return '我方主体'
  if (resource === 'upstreamCompanies') return '上游主体'
  if (resource === 'products') return '产品'
  if (resource === 'warehouses') return '仓库'
  return '合同'
}
