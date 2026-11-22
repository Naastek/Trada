import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { FolioHistoryPage } from './FolioHistoryPage'
import type { Bootstrap, HistoryChange } from './api'

const boot = { actor: { authUserId: 'qa-current', displayName: '当前维护人', canEdit: true, isPlatformAdmin: true }, catalogs: [{ key: 'locations', label: '仓库资料', nameField: '仓库名称', fields: [{ name: '仓库名称', type: 'text' }] }], records: [], sync: {} } as unknown as Bootstrap
const change: HistoryChange = { id: 'change-1', record: { id: 'location-1', kind: 'locations', label: 'QA 仓库', code: 'LOC-001' }, version: 2, action: 'updated', origin: { system: 'folio' }, actor: { authUserId: 'qa-another', displayName: '王小明' }, occurredAt: '2026-09-20T03:00:00.000Z', detectedAt: '2026-09-20T03:00:01.000Z', fieldChanges: [{ field: '仓库名称', label: '仓库名称', before: '旧仓库', after: '新仓库', beforeKnown: true, afterKnown: true }], evidence: { kind: 'local', exactFieldEvidence: true } }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
beforeEach(() => {
  window.history.replaceState(null, '', '/trada/folio/?view=history&history_actor=王小明&keep=1#history')
  vi.stubGlobal('fetch', vi.fn(async () => json({ changes: [change] })))
})
it('restores filters and opens a record or its before/after details without losing query state', async () => {
  const open = vi.fn()
  render(<FolioHistoryPage boot={boot} onOpenRecord={open} />)
  expect(await screen.findByRole('button', { name: 'QA 仓库' })).toBeInTheDocument()
  expect(screen.getByLabelText('操作者')).toHaveValue('王小明')
  const firstUrl = String(vi.mocked(fetch).mock.calls[0][0])
  expect(new URL(firstUrl, 'http://test').searchParams.get('actor')).toBe('王小明')
  fireEvent.click(screen.getByRole('button', { name: '查看内容' }))
  expect(screen.getByRole('cell', { name: '旧仓库' })).toBeInTheDocument()
  expect(screen.getByRole('cell', { name: '新仓库' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'QA 仓库' }))
  expect(open).toHaveBeenCalledWith('location-1')
  fireEvent.change(screen.getByLabelText('搜索资料或字段'), { target: { value: '地址' } })
  fireEvent.click(screen.getByRole('button', { name: '筛选' }))
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
  expect(new URLSearchParams(window.location.search).get('history_q')).toBe('地址')
  expect(window.location.search).toContain('keep=1')
  expect(window.location.hash).toBe('#history')
})
it('keeps pagination stable and does not duplicate a repeated change', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(json({ changes: [change], nextCursor: 'opaque-page-2' })).mockResolvedValueOnce(json({ changes: [change, { ...change, id: 'change-2', record: { ...change.record, label: '另一资料' } }] }))
  render(<FolioHistoryPage boot={boot} onOpenRecord={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: '加载更早记录' }))
  expect(await screen.findByRole('button', { name: '另一资料' })).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: 'QA 仓库' })).toHaveLength(1)
  expect(String(vi.mocked(fetch).mock.calls[1][0])).toContain('cursor=opaque-page-2')
})
it('reports failed reads and rejects inverted dates without issuing a request', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(json({ message: 'private driver message' }, 503)).mockResolvedValue(json({ changes: [] }))
  render(<FolioHistoryPage boot={boot} onOpenRecord={() => {}} />)
  expect(await screen.findByText('修改记录加载失败，请重试。')).toBeInTheDocument()
  expect(screen.queryByText('private driver message')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(await screen.findByText('没有匹配的修改记录。')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('记录开始日期'), { target: { value: '2026-09-21' } })
  fireEvent.change(screen.getByLabelText('记录结束日期'), { target: { value: '2026-09-20' } })
  fireEvent.click(screen.getByRole('button', { name: '筛选' }))
  expect(await screen.findByText('结束日期不能早于开始日期。')).toBeInTheDocument()
  expect(fetch).toHaveBeenCalledTimes(2)
})
it('uses the displayed module for filtering historical snapshots across pages', async () => {
  const snapshot = (id: string, kind: string, label: string): HistoryChange => ({
    ...change, id, occurredAt: null, record: { id, kind, label, code: null },
    origin: { system: 'system' }, actor: { displayName: null }, evidence: { kind: 'snapshot', exactFieldEvidence: false },
  })
  const rows = [
    snapshot('g', 'groups', '甲集团'), snapshot('e', 'entities', '乙主体'),
    snapshot('p', 'skus', '旧产品规格'), change, snapshot('u', 'memberships', '名称含产品'),
  ]
  vi.mocked(fetch).mockResolvedValueOnce(json({ changes: rows }))
    .mockResolvedValueOnce(json({ changes: [rows[0]], nextCursor: 'later' }))
    .mockResolvedValueOnce(json({ changes: rows.slice(1) }))
  render(<FolioHistoryPage boot={boot} onOpenRecord={() => {}} />)
  for (const [index, label] of ['往来集团', '主体', '产品', '地点', '模块未记录'].entries()) {
    const row = (await screen.findByRole('button', { name: rows[index].record.label })).closest('li')
    expect(row).toHaveTextContent(label)
  }
  fireEvent.click(screen.getByRole('combobox', { name: '选择资料模块' }))
  fireEvent.click(screen.getByRole('option', { name: '产品' }))
  fireEvent.click(screen.getByRole('button', { name: '筛选' }))
  expect(await screen.findByRole('button', { name: '旧产品规格' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '名称含产品' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'QA 仓库' })).not.toBeInTheDocument()
  expect(String(vi.mocked(fetch).mock.calls[2][0])).toContain('cursor=later')
  expect(screen.getByText('系统快照')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '查看内容' }))
  expect(screen.getByRole('table', { name: '快照字段对照' })).toBeInTheDocument()
  expect(screen.queryByText('修改前')).not.toBeInTheDocument()
})

it('recovers an untyped history row from its stable record ID', async () => {
  const untyped: HistoryChange = { ...change, record: { ...change.record, kind: 'legacy' } }
  const linkedBoot: Bootstrap = {
    ...boot,
    records: [{
      id: untyped.record.id, kind: 'locations', code: null, fields: {}, version: 3,
      createdAt: '', updatedAt: '', availability: 'available', syncStatus: 'synced', readonlyFields: [],
    }],
  }
  vi.mocked(fetch).mockImplementation(async () => json({ changes: [untyped] }))
  render(<FolioHistoryPage boot={linkedBoot} onOpenRecord={() => {}} />)
  expect((await screen.findByRole('button', { name: 'QA 仓库' })).closest('li')).toHaveTextContent('地点')
  fireEvent.click(screen.getByRole('combobox', { name: '选择资料模块' }))
  fireEvent.click(screen.getByRole('option', { name: '地点' }))
  fireEvent.click(screen.getByRole('button', { name: '筛选' }))
  expect((await screen.findByRole('button', { name: 'QA 仓库' })).closest('li')).toHaveTextContent('地点')
})
