import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { FolioCustomerIdentityStatus } from './FolioCustomerIdentityStatus'

it('offers a non-mutating review entry for a retained group binding', () => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
  try {
    render(<FolioCustomerIdentityStatus record={{ id: 'legacy-group', kind: 'groups', code: 'FG-001', version: 1, availability: 'available', fields: { 集团名称: '旧集团', 往来角色: ['客户'] } }} />)
    expect(screen.getByRole('button', { name: '核对主体' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '核对主体' }))
    expect(screen.getByRole('dialog', { name: '核对往来主体' })).toHaveTextContent('FG-001，旧集团')
    expect(screen.getByRole('link', { name: '查看往来主体' })).toHaveAttribute('href', expect.stringContaining('view=entities'))
    expect(screen.queryByRole('button', { name: /确认关联|保存/ })).not.toBeInTheDocument()
    expect(fetcher).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals() }
})

it('opens the exact existing entity for tag review without inventing a customer role', () => {
  render(<FolioCustomerIdentityStatus record={{ id: 'existing-entity', kind: 'entities', code: 'FE-001', version: 1, availability: 'available', fields: { 全名: '旧主体', 主体用途: ['往来主体'] } }} />)
  expect(screen.getByText('主体用途或客户标签待核对')).toBeInTheDocument()
  const link = screen.getByRole('link', { name: '在 Folio 核对' })
  expect(link).toHaveAttribute('href', expect.stringContaining('view=entities'))
  expect(link).toHaveAttribute('href', expect.stringContaining('record=existing-entity'))
})
