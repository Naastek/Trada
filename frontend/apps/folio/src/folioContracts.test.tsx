import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { CatalogEditorFields } from './EntityEditorFields'
import { folioTableColumns } from './folioTable'
import type { Catalog } from './api'

const contractsCatalog: Catalog = {
  key: 'contracts',
  label: '合同',
  nameField: '合同名称',
  fields: [
    { name: '合同名称', type: 'text', required: true },
    { name: '合同原编号', type: 'text' },
    { name: '合同类型', type: 'select', required: true, options: ['采购合同', '销售合同', '运输合同', '三方协议', '合作/其他协议'] },
    { name: '合同种类', type: 'select', required: true, options: ['正式合同', '框架合同', '补充协议', '报价单', '其他'] },
    { name: '我方主体', type: 'link', target: 'entities', required: true },
    { name: '签约相对方', type: 'link', target: 'entities', required: true },
    { name: '签约角色摘要', type: 'text' },
    { name: '客户集团', type: 'link', target: 'groups', single: true },
    { name: '涉及产品', type: 'link', target: 'products' },
    { name: '前序合同', type: 'link', target: 'contracts', single: true },
    { name: '签署日期', type: 'date' },
    { name: '约定生效日', type: 'date' },
    { name: '合同到期日', type: 'date' },
    { name: '币种', type: 'select', options: ['CNY', 'USD', 'HKD', 'EUR'] },
    { name: '合同约定金额', type: 'number' },
    { name: '合同原件', type: 'attachment' },
    { name: '备注', type: 'text' },
    { name: '资料状态', type: 'select', options: ['正常', '归档'] },
  ],
}

describe('Folio contracts UI structure', () => {
  it('renders 3-section contract editor and shows role summary only for tripartite or 3+ party contracts', () => {
    const { rerender } = render(
      <CatalogEditorFields
        catalog={contractsCatalog}
        draft={{ 合同类型: '采购合同', 我方主体: ['e1'], 签约相对方: ['e2'] }}
        renderField={(field) => <div key={field.name}>{field.name}</div>}
      />,
    )

    expect(screen.getByRole('region', { name: '分类与签约方' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '期限、总额与状态' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '原件与备注' })).toBeInTheDocument()
    expect(screen.queryByText('签约角色摘要')).not.toBeInTheDocument()

    rerender(
      <CatalogEditorFields
        catalog={contractsCatalog}
        draft={{ 合同类型: '三方协议', 我方主体: ['e1'], 签约相对方: ['e2', 'e3'] }}
        renderField={(field) => <div key={field.name}>{field.name}</div>}
      />,
    )
    expect(within(screen.getByRole('region', { name: '分类与签约方' })).getByText('签约角色摘要')).toBeInTheDocument()
  })

  it('defines compact contracts table columns without Feishu sync column', () => {
    const keys = folioTableColumns(contractsCatalog).map((col) => col.key)
    expect(keys).toContain('code')
    expect(keys).toContain('合同名称')
    expect(keys).toContain('合同原件')
    expect(keys).not.toContain('sync')
    void userEvent
    void vi
  })
})
