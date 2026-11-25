import type { ReactNode } from 'react'
import type { Catalog, CatalogField } from './api'

const entitySections = [
  { title: '基本信息', fields: ['全名', '简称', '主体用途', '往来角色'] },
  { title: '归属与登记', fields: ['所属集团', '税号', '登记地址', '资料状态'] },
  { title: '附件', fields: ['营业执照', '其他资质'] },
]

const locationSections = [
  { title: '名称与归属', fields: ['仓库名称', '所属集团', '资料状态'] },
  { title: '地址', fields: ['所在地区', '详细地址'] },
  { title: '联系人与电话', fields: ['联系人', '联系电话'] },
]

const contractSections = [
  {
    title: '分类与签约方',
    fields: ['合同名称', '合同原编号', '合同类型', '合同种类', '我方主体', '签约相对方', '签约角色摘要', '客户集团', '涉及产品', '前序合同'],
  },
  {
    title: '期限、总额与状态',
    fields: ['签署日期', '约定生效日', '合同到期日', '币种', '合同约定金额', '资料状态'],
  },
  {
    title: '原件与备注',
    fields: ['合同原件', '备注'],
  },
]

export function CatalogEditorFields({
  catalog,
  draft,
  renderField,
}: {
  catalog: Catalog
  draft?: Record<string, unknown>
  renderField: (field: CatalogField) => ReactNode
}) {
  const groups =
    catalog.key === 'contracts'
      ? contractSections
      : catalog.key === 'locations'
        ? locationSections
        : entitySections
  const fields = catalog.fields

  const showRoleSummary =
    catalog.key !== 'contracts' ||
    !draft ||
    draft['合同类型'] === '三方协议' ||
    ((Array.isArray(draft['我方主体']) ? draft['我方主体'].length : 0) +
      (Array.isArray(draft['签约相对方']) ? draft['签约相对方'].length : 0)) >= 3 ||
    (typeof draft['签约角色摘要'] === 'string' && draft['签约角色摘要'].trim().length > 0)

  return (
    <div className="folio-entity-editor">
      {groups.map((group) => (
        <section key={group.title} aria-label={group.title}>
          <h3>{group.title}</h3>
          <div className="folio-entity-editor__fields">
            {group.fields.flatMap((name) => {
              if (name === '签约角色摘要' && !showRoleSummary) return []
              const field = fields.find((item) => item.name === name)
              return field ? [renderField(field)] : []
            })}
          </div>
        </section>
      ))}
      {fields.filter((field) => !groups.some((group) => group.fields.includes(field.name))).map(renderField)}
    </div>
  )
}
