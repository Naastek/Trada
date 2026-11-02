import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { BootstrapPayload } from '../../shared/types'
import { FolioSelectionDialog } from './FolioSelectionDialog'

afterEach(() => vi.unstubAllGlobals())
it('selects the explicit Folio ID and retries only refresh after binding already succeeded', async () => {
  let posts = 0; let refreshes = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('folio-catalog')) return new Response(JSON.stringify({ records: [{ id: 'folio-client', code: 'FOL-G-000001', kind: 'groups', version: 3, availability: 'available', fields: { 集团名称: '可选客户', 往来角色: ['客户'], 资料状态: '使用中' } }], boundRecordIds: [] }))
    if (url.includes('folio-bindings')) { posts++; expect(JSON.parse(String(init?.body))).toMatchObject({ folioRecordId: 'folio-client', recordVersion: 3 }); return new Response('{}') }
    refreshes++
    return refreshes === 1 ? new Response('{}', { status: 503 }) : new Response(JSON.stringify({ masterData: { customers: [] } }))
  }))
  const onSaved = vi.fn()
  render(<FolioSelectionDialog resource="customers" bootstrap={{ masterData: { customers: [] } } as unknown as BootstrapPayload} onClose={vi.fn()} onSaved={onSaved} />)
  await userEvent.click(await screen.findByRole('combobox', { name: 'Folio 往来集团' }))
  await userEvent.click(await screen.findByRole('option', { name: /可选客户/ }))
  fireEvent.click(screen.getByRole('button', { name: '选用资料' }))
  expect(await screen.findByText('资料已选用，但列表刷新失败，请重试刷新列表。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '刷新列表' }))
  await waitFor(() => expect(onSaved).toHaveBeenCalledOnce())
  expect(posts).toBe(1)
  expect(refreshes).toBe(2)
})
