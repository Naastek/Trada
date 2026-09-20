import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { FolioVersions } from './FolioVersions'
import type { Actor, Catalog, FolioRecord, RecordRevision } from './api'

const actor: Actor = { authUserId: 'qa-user', displayName: '测试维护人', isPlatformAdmin: false, canEdit: true }
const catalog: Catalog = { key: 'groups', label: '往来集团', nameField: '集团名称', fields: [{ name: '集团名称', type: 'text' }, { name: '所属集团', type: 'link', target: 'groups' }, { name: '简称', type: 'text' }] }
const record: FolioRecord = { id: 'group-qa', kind: 'groups', code: 'CURRENT-001', fields: { 集团名称: '当前集团' }, version: 3, createdAt: '', updatedAt: '', syncStatus: 'synced', availability: 'available', readonlyFields: [] }
const linked: FolioRecord = { id: 'group-parent', kind: 'groups', code: 'PARENT-001', fields: { 集团名称: '当前关联集团' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', availability: 'available', readonlyFields: [] }
const revisions: RecordRevision[] = [
  { recordId: record.id, version: 2, code: 'OLD-002', availability: 'archived', fields: { 集团名称: '历史集团', 所属集团: ['group-parent'], 简称: '旧简称' }, externalId: null, source: 'manual', actorAuthUserId: 'qa-user', createdAt: '2026-09-20T04:00:00.000Z' },
  { recordId: record.id, version: 1, fields: { 集团名称: '更早集团' }, externalId: null, source: 'system-sync-status', actorAuthUserId: 'system:sync', createdAt: '2026-09-19T04:00:00.000Z' },
]
function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) }
function mount() { return render(<FolioVersions record={record} catalog={catalog} catalogs={[catalog]} records={[record, linked]} actor={actor} />) }

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => json({ revisions }))) })

it('lazily loads a selected complete snapshot without substituting current record metadata', async () => {
  mount()
  expect(fetch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '资料版本' }))
  expect(await screen.findByText('历史集团')).toBeInTheDocument()
  expect(vi.mocked(fetch)).toHaveBeenCalledWith('/trada/folio/api/records/groups/group-qa/history', expect.anything())
  const snapshot = screen.getByRole('table', { name: '版本资料快照' })
  expect(within(snapshot).getByRole('row', { name: '编号 OLD-002' })).toBeInTheDocument()
  expect(within(snapshot).getByRole('row', { name: '可用状态 已归档' })).toBeInTheDocument()
  expect(within(snapshot).getByText('当前名称：当前关联集团（当时名称未记录）')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '版本记录说明' }))
  expect(screen.getByText('版本也会记录同步状态变化，不代表每次都修改了资料字段。')).toBeInTheDocument()
})

it('labels absent historical metadata and sync-status revisions instead of inventing current values', async () => {
  mount(); fireEvent.click(screen.getByRole('button', { name: '资料版本' }))
  await screen.findByText('历史集团')
  fireEvent.click(screen.getByRole('combobox', { name: '选择查看版本' }))
  fireEvent.click(await screen.findByRole('option', { name: '版本 1 · 同步状态更新' }))

  const snapshot = screen.getByRole('table', { name: '版本资料快照' })
  expect(within(snapshot).getByRole('row', { name: '编号 当时编号未记录' })).toBeInTheDocument()
  expect(within(snapshot).getByRole('row', { name: '可用状态 当时可用状态未记录' })).toBeInTheDocument()
  expect(within(snapshot).getByRole('row', { name: '简称 当时字段未记录' })).toBeInTheDocument()
  expect(screen.getByText('此版本记录同步状态更新。')).toBeInTheDocument()
})

it('keeps a failed version request retryable', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(json({ message: 'failure' }, 503)).mockResolvedValueOnce(json({ revisions: [] }))
  mount(); fireEvent.click(screen.getByRole('button', { name: '资料版本' }))
  expect(await screen.findByText('资料版本加载失败，请重试。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  await waitFor(() => expect(screen.getByText('暂无资料版本')).toBeInTheDocument())
})
