import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FolioNumber } from './FolioNumber'
afterEach(() => vi.unstubAllGlobals())
it('shows only canonical codes and distinguishes missing mapping, missing code and read failure', async () => {
  const associate = vi.fn()
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({}, { status: 503 })).mockResolvedValueOnce(Response.json({ record: { id: 'folio-group', code: 'FOL-G-000007' } })))
  const view = render(<FolioNumber table="customers" sourceId="BUS-OLD" onAssociate={associate} />)
  fireEvent.click(await screen.findByRole('button', { name: '编号读取失败，重试' }))
  const code = await screen.findByRole('link', { name: 'FOL-G-000007' })
  expect(code).toHaveAttribute('target', '_blank')
  expect(screen.queryByText('BUS-OLD')).not.toBeInTheDocument()
  view.unmount()
  vi.mocked(fetch).mockResolvedValue(Response.json({}, { status: 404 }))
  const unknown = render(<FolioNumber table="customers" sourceId="old" onAssociate={associate} />)
  fireEvent.click(await screen.findByRole('button', { name: '关联 Folio' }))
  expect(associate).toHaveBeenCalledTimes(1)
  unknown.unmount()
  vi.mocked(fetch).mockResolvedValue(Response.json({ record: { id: 'folio-group', code: null } }))
  render(<FolioNumber table="customers" sourceId="old" />)
  expect(await screen.findByRole('link', { name: '待补号' })).toHaveAttribute('href', expect.stringContaining('sourceId=old'))
})

it('does not show a late code from the previously selected record', async () => {
  let finish!: (value: Response) => void
  vi.stubGlobal('fetch', vi.fn((url: string) => String(url).includes('id=old') ? new Promise<Response>(resolve => { finish = resolve }) : Promise.resolve(Response.json({ record: { id: 'new-folio', code: 'FOL-G-NEW' } }))))
  const view = render(<FolioNumber table="customers" sourceId="old" />)
  view.rerender(<FolioNumber table="customers" sourceId="new" />)
  await screen.findByRole('link', { name: 'FOL-G-NEW' })
  finish(Response.json({ record: { id: 'old-folio', code: 'FOL-G-OLD' } }))
  expect(screen.queryByRole('link', { name: 'FOL-G-OLD' })).not.toBeInTheDocument()
})

it('refreshes the canonical code when returning from Folio after assigning a missing number', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ record: { id: 'folio-group', code: null } })).mockResolvedValueOnce(Response.json({ record: { id: 'folio-group', code: 'FOL-G-000008' } })))
  render(<FolioNumber table="customers" sourceId="old" />)
  await screen.findByRole('link', { name: '待补号' })
  fireEvent.focus(window)
  expect(await screen.findByRole('link', { name: 'FOL-G-000008' })).toBeInTheDocument()
})

it('refreshes an existing row immediately after its association completes', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({}, { status: 404 })).mockResolvedValueOnce(Response.json({ record: { id: 'folio-group', code: 'FOL-G-000008' } })))
  render(<FolioNumber table="customers" sourceId="old" />)
  await screen.findByText('未关联 Folio')
  fireEvent(window, new Event('folio-source-binding-changed'))
  expect(await screen.findByRole('link', { name: 'FOL-G-000008' })).toBeInTheDocument()
})
