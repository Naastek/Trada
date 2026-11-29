import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'

import { FolioChangeList } from './FolioChangeList'
import type { Actor, Catalog, FolioRecord, HistoryChange } from './api'

const actor: Actor = { authUserId: 'reader', displayName: '阅读者', isPlatformAdmin: false, canEdit: false }
const catalog: Catalog = { key: 'groups', label: '往来集团', nameField: '集团名称', fields: [{ name: '集团名称', type: 'text' }] }
const record: FolioRecord = { id: 'group-1', kind: 'groups', code: 'GROUP-001', fields: { 集团名称: '示例集团' }, version: 2, createdAt: '', updatedAt: '', syncStatus: 'synced', availability: 'available', readonlyFields: [] }
const snapshot: HistoryChange = {
  id: 'snapshot-1', record: { id: record.id, kind: record.kind, code: record.code, label: '示例集团' }, version: 2, action: 'updated', origin: { system: 'folio' },
  actor: { authUserId: 'former-editor', displayName: '原维护人', displayNameSource: 'directory' }, occurredAt: null, detectedAt: '2026-09-20T02:12:48.000Z',
  fieldChanges: [{ field: '集团名称', label: '集团名称', before: '旧集团', after: '示例集团', beforeKnown: true, afterKnown: true }], evidence: { kind: 'snapshot', exactFieldEvidence: false },
}

it('labels an account-directory resolution and a snapshot without inventing an operation time', () => {
  render(<FolioChangeList changes={[{ ...snapshot, occurredAt: snapshot.detectedAt }]} catalogs={[catalog]} records={[record]} actor={actor} />)
  expect(screen.getByText('资料快照，Folio')).toBeInTheDocument()
  expect(screen.getByText(/原维护人（当前账号名称）/)).toBeInTheDocument()
  expect(screen.getByText(/快照记录时间：/)).toBeInTheDocument()
  expect(screen.queryByText(/时间未取得/)).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '查看内容' }))
  expect(screen.getByText('当前账号名称；历史记录未保存当时名称。')).toBeInTheDocument()
  expect(screen.queryByText('former-editor')).not.toBeInTheDocument()
  expect(screen.queryByText('上游提供时间')).not.toBeInTheDocument()
  expect(screen.getByText('这是本地修订快照，保留账号标识和修订记录时间；未保存当时姓名或实际操作时间。')).toBeInTheDocument()
})

it('shows an event without an occurrence time as a received record, rather than as a missing record time', () => {
  const event: HistoryChange = { ...snapshot, id: 'event-1', origin: { system: 'feishu' }, actor: { externalUserId: { openId: 'ou-editor' }, displayName: null }, evidence: { kind: 'event', exactFieldEvidence: true } }
  render(<FolioChangeList changes={[event]} catalogs={[catalog]} records={[record]} actor={actor} />)
  expect(screen.getByText('飞书变更记录，飞书')).toBeInTheDocument()
  expect(screen.getByText(/接收时间：.*操作时间未取得/)).toBeInTheDocument()
})

it('never uses an unresolved authUserId as the operator name and hides it from non-admins', () => {
  const unresolved = { ...snapshot, id: 'snapshot-unresolved', actor: { authUserId: 'disabled-editor', displayName: null } }
  render(<FolioChangeList changes={[unresolved]} catalogs={[catalog]} records={[record]} actor={actor} />)
  expect(screen.getByText(/未记录姓名的账号/)).toBeInTheDocument()
  expect(screen.queryByText('操作者未取得')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '查看内容' }))
  expect(screen.queryByText(/disabled-editor/)).not.toBeInTheDocument()
})

it('shows the account ID only as secondary detail to platform admins', () => {
  const unresolved = { ...snapshot, id: 'snapshot-unresolved', actor: { authUserId: 'disabled-editor', displayName: null } }
  render(<FolioChangeList changes={[unresolved]} catalogs={[catalog]} records={[record]} actor={{ ...actor, isPlatformAdmin: true }} />)
  expect(screen.queryByText(/账号 disabled-editor/)).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '查看内容' }))
  expect(screen.getByText('disabled-editor')).toBeInTheDocument()
})
