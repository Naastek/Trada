import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { FolioMasterDataActions } from './FolioMasterDataActions'
import type { BootstrapPayload } from '../../shared/types'

describe('FolioMasterDataActions', () => {
  it('creates shared records in Folio instead of requiring a second manual FormDesk intake', () => {
    render(<FolioMasterDataActions resource="customers" selection={{ bootstrap: {} as BootstrapPayload, onSaved: () => {} }} />)
    expect(screen.getByRole('link', { name: '在 Folio 新增往来主体' })).toHaveAttribute('href', expect.stringContaining('action=create'))
    expect(screen.queryByRole('button', { name: '添加往来主体' })).not.toBeInTheDocument()
  })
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
