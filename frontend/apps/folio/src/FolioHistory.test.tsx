import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { FolioHistory } from './FolioHistory'
import type { Actor, Catalog, FolioRecord, HistoryChange } from './api'

const actor: Actor = { authUserId: 'current-user', displayName: '当前用户', isPlatformAdmin: false, canEdit: true }
const catalog: Catalog = { key: 'groups', label: '往来集团', nameField: '集团名称', fields: [{ name: '集团名称', type: 'text' }, { name: '简称', type: 'text' }] }
const record: FolioRecord = { id: 'group-qa', kind: 'groups', code: 'QA-001', fields: { 集团名称: 'QA 新集团' }, version: 3, createdAt: '', updatedAt: '', syncStatus: 'synced', availability: 'available', readonlyFields: [] }
const change: HistoryChange = {
  id: 'change-qa', record: { id: record.id, kind: record.kind, code: record.code, label: 'QA 新集团' }, version: 3,
  action: 'updated', origin: { system: 'folio' }, actor: { authUserId: 'another-user', displayName: '王小明' },
  occurredAt: '2026-09-20T04:00:00.000Z', detectedAt: '2026-09-20T04:00:01.000Z',
  fieldChanges: [{ field: '集团名称', label: '集团名称', before: 'QA 旧集团', after: 'QA 新集团', beforeKnown: true, afterKnown: true }],
  evidence: { kind: 'local', exactFieldEvidence: true },
}
function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) }
function mount() { return render(<FolioHistory record={record} catalog={catalog} catalogs={[catalog]} records={[record]} actor={actor} />) }
beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => json({ changes: [change], revisions: [] }))) })

it('shows another authenticated editor and the exact before/after values on demand', async () => {
  mount()
  expect(fetch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '修改记录' }))
  expect(await screen.findByText(/王小明/)).toBeInTheDocument()
  expect(screen.queryByText('其他维护人')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '查看内容' }))
  const table = screen.getByRole('table', { name: '字段修改对照' })
  expect(within(table).getByRole('columnheader', { name: '修改前' })).toBeInTheDocument()
  expect(within(table).getByRole('cell', { name: 'QA 旧集团' })).toBeInTheDocument()
  expect(within(table).getByRole('cell', { name: 'QA 新集团' })).toBeInTheDocument()
})

it('distinguishes unknown Feishu actor, occurrence time and absent old evidence from explicit empty values', async () => {
  vi.mocked(fetch).mockResolvedValue(json({ changes: [{ ...change, origin: { system: 'feishu' }, actor: { displayName: null, externalUserId: { openId: 'ou-qa' } }, occurredAt: null, evidence: { kind: 'event', exactFieldEvidence: false }, fieldChanges: [{ field: '简称', label: '简称', before: null, after: null, beforeKnown: false, afterKnown: true }] }], revisions: [] }))
  mount(); fireEvent.click(screen.getByRole('button', { name: '修改记录' }))
  expect(await screen.findByText(/操作者未取得 · 接收时间：.*操作时间未取得/)).toBeInTheDocument()
  expect(screen.getByText('飞书变更记录 · 飞书')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '查看内容' }))
  expect(screen.getByText('ou-qa')).toBeInTheDocument()
  const row = screen.getByRole('row', { name: '简称 未取得 空' })
  expect(within(row).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['未取得', '空'])
})

it('keeps a failed history request retryable and labels polling snapshots without inventing past edits', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(json({ message: 'failure' }, 503)).mockResolvedValueOnce(json({ changes: [{ ...change, action: 'synced_from_feishu', origin: { system: 'feishu' }, actor: { displayName: null }, occurredAt: null, evidence: { kind: 'snapshot', exactFieldEvidence: false } }], revisions: [] }))
  mount(); fireEvent.click(screen.getByRole('button', { name: '修改记录' }))
  expect(await screen.findByText('修改记录加载失败，请重试。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(await screen.findByText('资料快照 · 飞书')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '查看内容' }))
  expect(screen.getByText('这是飞书同步快照，记录 Folio 检测到资料状态的时间；不代表一次可确认的资料操作。上游未提供操作者和实际修改时间。')).toBeInTheDocument()
})

it('labels a same-user fallback as the current account name rather than a recorded historical name', async () => {
  vi.mocked(fetch).mockResolvedValue(json({ changes: [{ ...change, actor: { authUserId: actor.authUserId, displayName: null } }], revisions: [] }))
  mount(); fireEvent.click(screen.getByRole('button', { name: '修改记录' }))
  expect(await screen.findByText(/当前用户（当前账号名称）/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '查看内容' }))
  expect(screen.getByText('当前账号名称；历史记录未保存当时名称。')).toBeInTheDocument()
})


it('identifies link labels as current names instead of inventing historical names', async () => {
  const linkedCatalog: Catalog = {...catalog, fields:[...catalog.fields,{name:'关联集团',type:'link',target:'groups'}]}
  vi.mocked(fetch).mockResolvedValue(json({changes:[{...change,fieldChanges:[{field:'关联集团',label:'关联集团',before:[],after:[record.id],beforeKnown:true,afterKnown:true}]}],revisions:[]}))
  render(<FolioHistory record={record} catalog={linkedCatalog} catalogs={[linkedCatalog]} records={[record]} actor={actor} />)
  fireEvent.click(screen.getByRole('button',{name:'修改记录'}))
  fireEvent.click(await screen.findByRole('button',{name:'查看内容'}))
  expect(screen.getByRole('cell',{name:'当前名称：QA 新集团（当时名称未记录）'})).toBeInTheDocument()
})
