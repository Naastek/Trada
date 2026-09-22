import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FolioSourceLink } from './FolioSourceLink'

describe('FolioSourceLink', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens an unmapped source inside FormDesk with the Folio mark', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '来源映射未建立' }), { status: 404 })))
    render(<FolioSourceLink sourceId="customer-tastient" table="customers" />)
    const trigger = await screen.findByRole('button', { name: '在 FormDesk 中打开 Folio 资料' })
    expect(trigger.querySelector('svg')).not.toBeNull()
    expect(trigger).not.toHaveTextContent(/^R$/)
    expect(trigger).not.toHaveAttribute('target')

    await userEvent.click(trigger)
    expect(await screen.findByRole('dialog', { name: 'Folio 资料' })).toHaveTextContent('当前资料尚未映射到 Folio')
  })
})
