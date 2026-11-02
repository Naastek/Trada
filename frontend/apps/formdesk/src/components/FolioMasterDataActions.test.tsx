import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { FolioMasterDataActions } from './FolioMasterDataActions'

describe('FolioMasterDataActions', () => {
  it('routes common-data lookup to Folio without exposing a FormDesk create action', () => {
    render(<FolioMasterDataActions resource="customers" />)

    const link = screen.getByRole('link', { name: '查看往来主体资料' })
    expect(link).toHaveAttribute('href', expect.stringContaining('/trada/folio/?view=entities'))
    expect(link).toHaveAttribute('target', '_blank')
    expect(screen.queryByRole('button', { name: '新建客户' })).not.toBeInTheDocument()
  })

  it('keeps the Folio entry visible but disabled for a read-only preview', () => {
    render(<FolioMasterDataActions disabled resource="customers" />)
    expect(screen.getByRole('button', { name: '查看往来主体资料' })).toBeDisabled()
  })
})
