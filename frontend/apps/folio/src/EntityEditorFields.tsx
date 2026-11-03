import type { ReactNode } from 'react'
import type { CatalogField } from './api'

const groups = [
  { title: '基本信息', fields: ['全名', '简称', '主体用途', '往来角色'] },
  { title: '归属与登记', fields: ['所属集团', '税号', '登记地址', '资料状态'] },
  { title: '附件', fields: ['营业执照', '其他资质'] },
]

export function EntityEditorFields({ fields, renderField }: { fields: CatalogField[]; renderField: (field: CatalogField) => ReactNode }) {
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
