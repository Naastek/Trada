import type { FolioSection } from './types'

export type FolioSectionConfig = {
  value: FolioSection
  label: string
  tabLabel: string
  tableLabel: string
  createLabel: string
  titleHint?: string
}

export const FOLIO_SECTIONS: readonly FolioSectionConfig[] = [
  { value: 'entities', label: '主体', tabLabel: '主体', tableLabel: '自有主体', createLabel: '新增主体' },
  {
    value: 'customerGroups',
    label: '往来集团',
    tabLabel: '往来集团',
    tableLabel: '往来集团',
    createLabel: '新增客户集团',
    titleHint: '集团仅用于归总；签约主体在往来单位维护。',
  },
  { value: 'parties', label: '往来单位', tabLabel: '往来单位', tableLabel: '往来单位', createLabel: '新增往来单位' },
  { value: 'categories', label: '品类', tabLabel: '品类', tableLabel: '品类', createLabel: '新增品类' },
  { value: 'products', label: '产品', tabLabel: '产品信息', tableLabel: '产品信息', createLabel: '新增产品' },
]

export const FOLIO_STATUS_SCOPES = [
  { value: 'all' as const, label: '全部' },
  { value: 'active' as const, label: '启用' },
  { value: 'inactive' as const, label: '停用' },
]
