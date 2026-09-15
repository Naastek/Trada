import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FolioSourceLink } from './FolioSourceLink'

describe('FolioSourceLink', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens Folio with the Folio mark and does not use Richer branding', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '来源映射未建立' }), { status: 404 })))
    render(<FolioSourceLink sourceId="customer-tastient" table="customers" />)
    const link = await screen.findByRole('link', { name: '在 Folio 打开' })
    expect(link).toHaveAttribute('href', expect.stringContaining('/trada/folio/?'))
    expect(link.getAttribute('href')).toContain('view=groups')
    expect(link.getAttribute('href')).not.toMatch(/richer/i)
    expect(link.querySelector('svg')).not.toBeNull()
    expect(link).not.toHaveTextContent(/^R$/)
  })
})
