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

export function CatalogEditorFields({ catalog, renderField }: { catalog: Catalog; renderField: (field: CatalogField) => ReactNode }) {
  const groups = catalog.key === 'locations' ? locationSections : entitySections
  const fields = catalog.fields
  return <div className="folio-entity-editor">
    {groups.map(group => <section key={group.title} aria-label={group.title}>
      <h3>{group.title}</h3>
      <div className="folio-entity-editor__fields">{group.fields.flatMap(name => {
        const field = fields.find(item => item.name === name)
        return field ? [renderField(field)] : []
      })}</div>
    </section>)}
    {fields.filter(field => !groups.some(group => group.fields.includes(field.name))).map(renderField)}
  </div>
}
