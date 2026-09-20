import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Bootstrap } from './api'
import { FolioTasksPage } from './FolioTasksPage'
import type { FolioTask } from './taskApi'

const task: FolioTask = {
  id: 'task-feishu', type: 'feishu_conflict', status: 'unassigned', kind: '飞书同步冲突', label: '往来集团：华东集团',
  recordId: 'group-1', recordKind: 'groups', assignee: null, version: 1, createdAt: '2026-09-20T01:00:00.000Z', updatedAt: '2026-09-20T01:00:00.000Z', resolvedAt: null,
  events: [{ id: 'event-created', action: 'created', actor: { authUserId: 'system:folio', displayName: null }, createdAt: '2026-09-20T01:00:00.000Z' }], readAt: null,
  underlying: { fieldName: '简称', baselineValue: '原简称', localValue: 'Folio 简称', externalValue: '飞书简称' },
}
const boot: Bootstrap = {
  actor: { authUserId: 'user-1', displayName: '当前用户', isPlatformAdmin: true, canEdit: true },
  catalogs: [], records: [], sync: { configured: true, running: false, lastRun: null, counts: {}, conflicts: [] },
}
function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) }

beforeEach(() => {
  window.history.replaceState(null, '', '/trada/folio/')
  let listedTask = task
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/tasks/task-feishu/assignees')) return json({ assignees: [{ id: 'user-2', displayName: '王小明' }] })
    if (url.includes('/tasks/task-feishu/read')) { listedTask={...listedTask,readAt:'2026-09-20T01:01:00Z'}; return new Response(null, { status: 204 }) }
    if (url.includes('/tasks/task-feishu/assign')) { listedTask = { ...task, status: 'pending', assignee: { id: 'user-2', displayName: '王小明' }, version: 2, readAt: '2026-09-20T01:02:00.000Z' }; return json({ task: listedTask }) }
    if (url.includes('/tasks/task-feishu/resolve')) { listedTask = { ...listedTask, status: 'resolved', version: 3, resolvedAt: '2026-09-20T01:03:00.000Z', readAt: '2026-09-20T01:02:00.000Z' }; return json({ task: listedTask, result: {} }) }
    if (url.includes('/tasks')) return json({ tasks: [listedTask], counts: { pending: listedTask.status === 'resolved' ? 0 : 1, unread: listedTask.readAt ? 0 : 1 } })
    return json({})
  }))
})

it('restores task filters from the URL and asks the server to filter before pagination', async () => {
  window.history.replaceState(null, '', '/trada/folio/?keep=this&tasks_status=pending&tasks_assignee=user-2#tasks')
  render(<FolioTasksPage boot={boot} onChanged={() => undefined} onCountsChange={() => undefined} onOpenRecord={() => undefined} />)

  await screen.findByText('往来集团：华东集团')
  expect(vi.mocked(fetch)).toHaveBeenCalledWith('/trada/folio/api/tasks?status=pending&assigneeAuthUserId=user-2', expect.anything())
  expect(window.location.search).toBe('?keep=this&tasks_status=pending&tasks_assignee=user-2')
  expect(window.location.hash).toBe('#tasks')
})

it('assigns with expectedVersion, preserves its flow history, and resolves the Feishu conflict through an explicit choice', async () => {
  const onCountsChange = vi.fn()
  const onChanged = vi.fn()
  const onOpenRecord = vi.fn()
  render(<FolioTasksPage boot={boot} onChanged={onChanged} onCountsChange={onCountsChange} onOpenRecord={onOpenRecord} />)

  await screen.findByText('往来集团：华东集团')
  fireEvent.click(screen.getByRole('button', { name: /飞书同步冲突/ }))
  expect(await screen.findByText('创建事项')).toBeInTheDocument()
  expect(vi.mocked(fetch)).toHaveBeenCalledWith('/trada/folio/api/tasks/task-feishu/read', expect.objectContaining({body:JSON.stringify({expectedVersion:1})}))
  expect(screen.getByRole('table', { name: '冲突值对照' })).toBeInTheDocument()
  expect(screen.getByText('原简称')).toBeInTheDocument()
  expect(screen.getByText('Folio 简称')).toBeInTheDocument()
  expect(screen.getByText('飞书简称')).toBeInTheDocument()
  expect(screen.getByText(/系统 ·/)).toBeInTheDocument()
  expect(screen.queryByText('system:folio')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '分配处理人' }))
  await screen.findByRole('dialog', { name: '分配处理人' })
  fireEvent.click(screen.getByRole('combobox', { name: '选择处理人' }))
  fireEvent.click(await screen.findByRole('option', { name: '王小明' }))
  fireEvent.change(screen.getByRole('textbox', { name: '备注' }), { target: { value: '请优先核对简称' } })
  fireEvent.click(screen.getByRole('button', { name: '确认分配' }))

  await waitFor(() => expect(screen.queryByRole('dialog', { name: '分配处理人' })).not.toBeInTheDocument())
  expect(vi.mocked(fetch)).toHaveBeenCalledWith('/trada/folio/api/tasks/task-feishu/assign', expect.objectContaining({ method: 'POST', body: JSON.stringify({ expectedVersion: 1, assigneeAuthUserId: 'user-2', note: '请优先核对简称' }) }))
  expect(screen.getByText('待处理')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '保留 Folio' }))
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2))
  expect(vi.mocked(fetch)).toHaveBeenCalledWith('/trada/folio/api/tasks/task-feishu/resolve', expect.objectContaining({ method: 'POST', body: JSON.stringify({ expectedVersion: 2, choice: 'local' }) }))
  expect(screen.getByText('已解决')).toBeInTheDocument()
  expect(onCountsChange).toHaveBeenLastCalledWith({ pending: 0, unread: 0 })
  fireEvent.click(screen.getByRole('button', { name: '查看关联资料' }))
  expect(onOpenRecord).toHaveBeenCalledWith('group-1')
})

it('does not expose internal task keys or enable a decision without every value to compare', async () => {
  const incomplete: FolioTask = { ...task, underlying: { fieldName: '简称', baselineValue: '原简称', localValue: 'Folio 简称' } }
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => String(input).includes('/tasks') ? json({ tasks: [incomplete], counts: { pending: 1, unread: 0 } }) : json({}))
  render(<FolioTasksPage boot={boot} onChanged={() => undefined} onCountsChange={() => undefined} onOpenRecord={() => undefined} />)

  await screen.findByText('往来集团：华东集团')
  fireEvent.click(screen.getByRole('button', { name: /飞书同步冲突/ }))
  expect(await screen.findByText('未取得完整的冲突值，暂不能裁决。')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '保留 Folio' })).toBeDisabled()
  expect(screen.queryByText('conflictId')).not.toBeInTheDocument()
})

it('lets a viewer assign and access transfer while hiding resolution actions', async () => {
  render(<FolioTasksPage boot={{ ...boot, actor: { ...boot.actor, canEdit: false } }} onChanged={() => undefined} onCountsChange={() => undefined} onOpenRecord={() => undefined} />)
  await screen.findByText('往来集团：华东集团')
  fireEvent.click(screen.getByRole('button', { name: /飞书同步冲突/ }))
  expect(screen.queryByRole('button', { name: '保留 Folio' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '采用飞书' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '分配处理人' }))
  await screen.findByRole('dialog', { name: '分配处理人' })
  fireEvent.click(screen.getByRole('combobox', { name: '选择处理人' }))
  fireEvent.click(await screen.findByRole('option', { name: '王小明' }))
  fireEvent.click(screen.getByRole('button', { name: '确认分配' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '分配处理人' })).not.toBeInTheDocument())
  fireEvent.click(screen.getByRole('button', { name: '转交' }))
  expect(await screen.findByRole('dialog', { name: '转交事项' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '采用飞书' })).not.toBeInTheDocument()
})

it('uses the approved business label for a projection field instead of its source key', async () => {
  const projection: FolioTask = { ...task, id: 'task-projection', type: 'projection_exception', label: '仓库：南沙仓', underlying: { fieldName: 'receiverPhone', expected: '020-1111', desired: '020-2222', current: '020-3333' } }
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => String(input).includes('/tasks') ? json({ tasks: [projection], counts: { pending: 1, unread: 0 } }) : json({}))
  render(<FolioTasksPage boot={boot} onChanged={() => undefined} onCountsChange={() => undefined} onOpenRecord={() => undefined} />)

  await screen.findByText('仓库：南沙仓')
  fireEvent.click(screen.getByRole('button', { name: /应用同步异常/ }))
  const table = await screen.findByRole('table', { name: '冲突值对照' })
  expect(screen.getByRole('row', { name: '联系电话 020-1111 020-2222 020-3333' })).toBeInTheDocument()
  expect(within(table).queryByText('receiverPhone')).not.toBeInTheDocument()
})

it('keeps the transfer dialog open and shows the actual version error', async () => {
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/tasks/task-feishu/read')) return new Response(null, { status: 204 })
    if (url.includes('/tasks/task-feishu/assignees')) return json({ assignees: [{ id: 'user-2', displayName: '王小明' }] })
    if (url.includes('/tasks/task-feishu/transfer')) return json({ message: '待处理事项已变化，请刷新后重试。' }, 409)
    if (url.includes('/tasks')) return json({ tasks: [{ ...task, status: 'pending', assignee: { id: 'user-1', displayName: '当前用户' } }], counts: { pending: 1, unread: 0 } })
    return json({})
  })
  render(<FolioTasksPage boot={boot} onChanged={() => undefined} onCountsChange={() => undefined} onOpenRecord={() => undefined} />)

  await screen.findByText('往来集团：华东集团')
  fireEvent.click(screen.getByRole('button', { name: /飞书同步冲突/ }))
  fireEvent.click(screen.getByRole('button', { name: '转交' }))
  await screen.findByRole('dialog', { name: '转交事项' })
  fireEvent.click(screen.getByRole('combobox', { name: '选择处理人' }))
  fireEvent.click(await screen.findByRole('option', { name: '王小明' }))
  fireEvent.click(screen.getByRole('button', { name: '确认转交' }))

  expect(await screen.findByText('待处理事项已变化，请刷新后重试。')).toBeInTheDocument()
  expect(screen.getByRole('dialog', { name: '转交事项' })).toBeInTheDocument()
})

it('keeps the item unread and offers a retry when marking it read fails', async () => {
  let readAttempts = 0
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/tasks/task-feishu/read')) {
      readAttempts += 1
      return readAttempts === 1 ? json({ message: '已读状态暂时无法保存。' }, 500) : new Response(null, { status: 204 })
    }
    if (url.includes('/tasks')) return json({ tasks: [task], counts: { pending: 1, unread: 1 } })
    return json({})
  })
  render(<FolioTasksPage boot={boot} onChanged={() => undefined} onCountsChange={() => undefined} onOpenRecord={() => undefined} />)

  await screen.findByText('往来集团：华东集团')
  fireEvent.click(screen.getByRole('button', { name: /飞书同步冲突/ }))
  expect(await screen.findByText('已读状态暂时无法保存。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  await waitFor(() => expect(screen.queryByText('已读状态暂时无法保存。')).not.toBeInTheDocument())
  expect(readAttempts).toBe(2)
})


it('retains the assignees and final choice for each historical transfer', async () => {
  const resolved: FolioTask = {...task,status:'resolved',readAt:'2026-09-20T03:00:00Z',assignee:{id:'person-c',displayName:'丙'},events:[
    {id:'assigned',action:'assigned',actor:{authUserId:'person-a',displayName:'甲'},createdAt:task.createdAt,details:{fromAssignee:null,toAssignee:{id:'person-b',displayName:'乙'}}},
    {id:'transferred',action:'transferred',actor:{authUserId:'person-b',displayName:'乙'},createdAt:task.createdAt,details:{fromAssignee:{id:'person-b',displayName:'乙'},toAssignee:{id:'person-c',displayName:'丙'}}},
    {id:'resolved',action:'resolved',actor:{authUserId:'person-c',displayName:'丙'},createdAt:task.createdAt,details:{choice:'external'}},
    {id:'legacy',action:'transferred',actor:{authUserId:'person-old',displayName:null},createdAt:task.createdAt},
  ]}
  vi.mocked(fetch).mockResolvedValue(json({tasks:[resolved],counts:{pending:0,unread:0}}))
  render(<FolioTasksPage boot={boot} onChanged={()=>undefined} onCountsChange={()=>undefined} onOpenRecord={()=>undefined} />)
  fireEvent.click(await screen.findByRole('button',{name:'飞书同步冲突'}))
  expect(screen.getByText('未分配 → 乙')).toBeInTheDocument()
  expect(screen.getByText('乙 → 丙')).toBeInTheDocument()
  expect(screen.getByText('采用飞书')).toBeInTheDocument()
  expect(screen.getByText('当时负责人未记录')).toBeInTheDocument()
  expect(screen.queryByText('person-old')).not.toBeInTheDocument()
})


it('refreshes a stale read without marking the newer task revision as read', async () => {
  let calls = 0
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
    if (String(input).endsWith('/read')) return json({message:'待处理事项已变化，请刷新后重试'},409)
    calls++
    return json({tasks:[{...task,version:calls>1?2:1}],counts:{pending:1,unread:1}})
  })
  const counts=vi.fn()
  render(<FolioTasksPage boot={boot} onChanged={()=>undefined} onCountsChange={counts} onOpenRecord={()=>undefined} />)
  fireEvent.click(await screen.findByRole('button',{name:'飞书同步冲突'}))
  await waitFor(()=>expect(calls).toBeGreaterThan(1))
  expect(counts).toHaveBeenLastCalledWith({pending:1,unread:1})
  expect(screen.getByText('1 项未读')).toBeInTheDocument()
})
