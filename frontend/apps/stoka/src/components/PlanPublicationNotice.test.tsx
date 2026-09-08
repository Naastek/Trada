import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlanPublicationNotice } from './PlanPublicationNotice'
import { usePlanPublication } from '../hooks/usePlanPublication'

const publication = { revision: '00000000-0000-4000-8000-000000000001', publisherName: '示例推送人', publishedAt: '2026-09-08T01:00:00Z', unread: true, items: [
  { planId: 'plan-1', customerName: '示例客户', productName: '示例产品', start: '2026-09-01', end: '2026-09-30', amplificationPct: '130.00' },
] }
function Host() {
  const current = usePlanPublication('viewer', true)
  return <PlanPublicationNotice notice={current.notice} onAcknowledged={() => current.setNotice(null)} onChanged={() => current.reload(true)} />
}
afterEach(() => vi.unstubAllGlobals())
describe('publication notice', () => {
  it('shows on the first entry, acknowledges explicitly and stays silent on later entries', async () => {
    let unread = true
    const fetchMock = vi.fn(async (_url, init) => {
      if (init?.method === 'POST') { unread = false; return Response.json({ acknowledged: true }) }
      return Response.json({ version: 1, publication: { ...publication, unread } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    const view = render(<Host />)
    expect(await screen.findByRole('dialog', { name: '计划放大设置已更新' })).toHaveTextContent('130%')
    await user.click(screen.getByRole('button', { name: '知道了' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(fetchMock.mock.calls.find(([, init]) => init.method === 'POST')?.[1].body).toContain(publication.revision)
    view.unmount()
    render(<Host />)
    await act(async () => { await Promise.resolve() })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
  it('refreshes published settings in an open page without interrupting it with the next-login notice', async () => {
    let unread = false
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ version: 1, publication: { ...publication, unread } })))
    const view = render(<Host />)
    await act(async () => { await Promise.resolve() })
    unread = true
    await act(async () => window.dispatchEvent(new CustomEvent('stoka:data-changed', { detail: { reason: 'plan-amplification' } })))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    view.unmount()
    render(<Host />)
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })
})
