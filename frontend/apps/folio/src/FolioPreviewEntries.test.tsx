import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'

vi.mock('@trada/shared/browserTransport', async (importOriginal) => ({ ...(await importOriginal<typeof import('@trada/shared/browserTransport')>()), isReadOnlyPreviewActive: () => true }))
import App from './App'

const catalog = { key: 'groups', label: '往来集团', nameField: '集团名称', fields: [{ name: '集团名称', type: 'text' }] }
const record = { id: 'group-1', kind: 'groups', code: 'GRP-001', fields: { 集团名称: '华东集团', 资料状态: '正常' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', availability: 'available', readonlyFields: [] }
const sync = { configured: true, running: false, lastRun: null, counts: { pending: 0, synced: 1, conflict: 0, error: 0, missing: 0, uncertain: 0 }, conflicts: [] }
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

function mountAs(actor: Record<string, unknown>) {
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
    const href = String(url)
    if (href.includes('/bootstrap')) return json({ actor: { authUserId: 'target', displayName: '目标账号', isPlatformAdmin: false, ...actor }, catalogs: [catalog], records: [record], sync })
    if (href === `${TRADA_API_BASE_PATHS.passauth}/auth/preferences/theme`) return json({ theme: 'turquoise', revision: 0 })
    return json({})
  }))
  return render(<ToastProvider eventName="folio:toast"><App /></ToastProvider>)
}

describe('Folio read-only preview entry preview', () => {
  beforeEach(() => window.history.replaceState(null, '', '/trada/folio/?view=groups'))
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('shows the target account\'s edit entries as disabled and never as live controls', async () => {
    mountAs({ canEdit: true, permissionKeys: ['records.view', 'records.create', 'records.edit', 'sync.run'] })
    const create = await screen.findByRole('button', { name: '新建往来集团' })
    expect(create).toBeDisabled()
    expect(create).toHaveAttribute('title', expect.stringContaining('只读模拟'))
    expect(screen.getByRole('button', { name: '同步' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '编辑' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '查看资料' })).not.toBeInTheDocument()
    const row = screen.getByRole('row', { name: /华东集团/ })
    row.focus()
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(await screen.findByRole('dialog', { name: '查看往来集团' })).toBeInTheDocument()
  })

  it('does not advertise entries the target account lacks', async () => {
    mountAs({ canEdit: true, permissionKeys: ['records.view'] })
    await screen.findByRole('button', { name: '查看资料' })
    expect(screen.queryByRole('button', { name: '新建往来集团' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '同步' })).not.toBeInTheDocument()
  })
})
