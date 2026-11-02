import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FolioSourceLink } from './FolioSourceLink'

describe('FolioSourceLink', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens the matching Folio catalog without guessing a mapping for an unmapped source', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '来源映射未建立' }), { status: 404 })))
    render(<FolioSourceLink sourceId="customer-tastient" table="customers" />)
    const trigger = await screen.findByRole('link', { name: '在 Folio 查看共同资料' })
    expect(trigger.querySelector('svg')).not.toBeNull()
    expect(trigger).not.toHaveTextContent(/^R$/)
    expect(trigger).toHaveAttribute('target', '_blank')
    expect(trigger).toHaveAttribute('href', expect.stringContaining('/trada/folio/?view=entities'))
    expect(trigger).not.toHaveAttribute('href', expect.stringContaining('sourceId=customer-tastient'))
  })

  it('uses stable source identity to locate a mapped record in Folio', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      record: { id: 'group-1' },
      managedFields: ['集团名称'],
    }))))
    render(<FolioSourceLink sourceId="customer-tastient" table="customers" />)
    const trigger = await screen.findByRole('link', { name: '在 Folio 查看共同资料' })
    expect(trigger).toHaveAttribute('href', expect.stringContaining('sourceApp=formdesk'))
    expect(trigger).toHaveAttribute('href', expect.stringContaining('sourceTable=customers'))
    expect(trigger).toHaveAttribute('href', expect.stringContaining('sourceId=customer-tastient'))
  })
})
