import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { BUTTERCHECK_WORKSPACE_INVALID_EVENT, type Evidence, type Material, type Task } from './api'

const evidence = (fileId: string): Evidence => ({ id: 'evidence-1', fileId, page: 1, x: 1, y: 1, width: 20, height: 20, pageWidth: 100, pageHeight: 100, imageUrl: `/api/tasks/task-1/files/${fileId}/evidence/evidence-1`, pageUrl: `/api/tasks/task-1/files/${fileId}/page/1` })
const material: Material = { id: 'file-1', name: '华东 2 月送货单.pdf', digest: 'delivery', mimeType: 'application/pdf', kind: 'delivery', status: 'ready', pages: 1, rows: [{ id: 'row-1', batch: { field: 'batch', raw: '23377046', value: '23377046', evidence: evidence('file-1') } }], observations: [], originalUrl: '/api/tasks/task-1/files/file-1/original' }
const task: Task = { id: 'task-1', name: '即时核对', ownerId: 'u-1', revision: 3, createdAt: '', updatedAt: '', status: 'review', materials: [material], batches: [{ id: 'batch-1', number: '23377046', date: '2026/2/22', rowIds: ['row-1'], candidates: [] }], checks: [{ id: 'check-1', batchId: 'batch-1', field: 'batch', label: '批次号', status: 'consistent', message: '送货单与单证批次号一致', sources: [{ label: '送货单', fileId: 'file-1', raw: '23377046', value: '23377046', evidence: evidence('file-1') }] }], associations: [], corrections: [], audit: [], blockers: [] }
const draft: Task = { ...task, materials: [], batches: [], checks: [], revision: 1 }
let bootstrapTasks: Task[] = [task]
let uploadFailures = 0
let clearFails = false
let sessionCleared = false
let imageFails = false
let generation = 1
let startConflicts = 0
let startReturnsEmpty = false
let logoutFailures = 0
class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = []
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null
  constructor(readonly name: string) { FakeBroadcastChannel.instances.push(this) }
  postMessage(message: unknown) { void message }
  close() {}
}

describe('为了黄油！单工作台', () => {
  it('marks the current App in the mobile switcher without replacing the current session', async () => {
    render(<App />)
    await screen.findByText('梅')
    fireEvent.click(screen.getByRole('button', { name: '打开所有应用' }))
    const current = document.querySelector<HTMLAnchorElement>('.mobile-app-switch-panel a[href="/trada/buttercheck/"]')!
    expect(current).toHaveAttribute('aria-current', 'page')
    expect(current).toHaveClass('mobile-menu__item--active')
    expect(document.querySelector('.mobile-app-switch-panel a[href="/trada/passauth/"]')).not.toHaveAttribute('aria-current')
    expect(fireEvent.click(current)).toBe(false)
  })
  afterEach(() => cleanup())
  beforeEach(() => {
    bootstrapTasks = [task]; uploadFailures = 0; clearFails = false; sessionCleared = false; imageFails = false; generation = 1; startConflicts = 0; startReturnsEmpty = false; logoutFailures = 0; FakeBroadcastChannel.instances = []
    window.history.replaceState(null, '', '/trada/buttercheck/?filter=mine#evidence')
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST' && url.endsWith('/session/start')) { if (startConflicts-- > 0) return new Response(JSON.stringify({ message: '会话已更新' }), { status: 409 }); return new Response(JSON.stringify({ actor: { authUserId: 'u-1', username: 'mei', displayName: '梅', isPlatformAdmin: false }, tasks: sessionCleared || startReturnsEmpty ? [] : bootstrapTasks, sessionGeneration: generation++ }), { status: 200 }) }
      if (url.endsWith('/bootstrap')) return new Response(JSON.stringify({ actor: { authUserId: 'u-1', username: 'mei', displayName: '梅', isPlatformAdmin: false }, tasks: sessionCleared ? [] : bootstrapTasks, sessionGeneration: generation++ }), { status: 200 })
      if (init?.method === 'DELETE' && url.endsWith('/session')) { if (!clearFails) sessionCleared = true; return new Response(clearFails ? 'failed' : null, { status: clearFails ? 500 : 204 }) }
      if (init?.method === 'POST' && url.endsWith('/auth/logout')) return new Response(logoutFailures-- > 0 ? 'failed' : null, { status: logoutFailures >= 0 ? 500 : 204 })
      if (init?.method === 'POST' && url.endsWith('/tasks')) return new Response(JSON.stringify({ task: draft }), { status: 200 })
      if (init?.method === 'POST' && url.endsWith('/files')) { if (uploadFailures-- > 0) return new Response(JSON.stringify({ message: '上传失败，请重试。' }), { status: 500 }); return new Response(JSON.stringify({ task }), { status: 200 }) }
      if (url.endsWith('/tasks/task-1')) return new Response(JSON.stringify({ task: bootstrapTasks.find((item) => item.id === 'task-1') ?? task }), { status: 200 })
      if (url.includes('/evidence/')) { if (imageFails) { imageFails = false; return new Response('missing', { status: 500 }) }; return new Response('image', { status: 200, headers: { 'Content-Type': 'image/png' } }) }
      if (url.includes('/page/') || url.includes('/original')) return new Response('page', { status: 200, headers: { 'Content-Type': 'image/png' } })
      return new Response(JSON.stringify({ message: '未知请求' }), { status: 404 })
    }))
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: vi.fn(() => 'blob:evidence'), revokeObjectURL: vi.fn() }))
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel)
  })

  it('shows upload fields immediately without a start button or dialog', async () => {
    bootstrapTasks = []
    render(<App />)
    await screen.findByLabelText('粘贴文字信息')
    expect(screen.queryByRole('button', { name: '开始核对' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '上传并识别' })).toBeDisabled()
    expect(screen.queryByLabelText('任务名称')).not.toBeInTheDocument()
  })

  it('does not retry a CAS-conflicted session start against a newer workspace', async () => {
    startConflicts = 1
    render(<App />)
    await screen.findByText('当前核对已在另一页面更新，请重新加载。')
    expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => String(input).endsWith('/session/start') && (init as RequestInit | undefined)?.method === 'POST')).toHaveLength(1)
  })

  it('keeps the current navigation value in the URL after refresh while clearing stale workspace state', async () => {
    startReturnsEmpty = true
    window.history.replaceState(null, '', '/trada/buttercheck/?task=stale&batch=old&tab=details&filter=mine#evidence')
    render(<App />)
    await screen.findByLabelText('粘贴文字信息')
    const params = new URLSearchParams(window.location.search)
    expect(params.get('task')).toBeNull()
    expect(params.get('batch')).toBeNull()
    expect(params.get('tab')).toBeNull()
    expect(params.get('filter')).toBe('mine')
    expect(window.location.hash).toBe('#evidence')
  })

  it('creates one internal task and preserves files after the first upload failure', async () => {
    bootstrapTasks = []; uploadFailures = 1
    render(<App />)
    await screen.findByLabelText('粘贴文字信息')
    fireEvent.change(screen.getByLabelText('核对资料'), { target: { files: [new File(['pdf'], '当前资料.pdf', { type: 'application/pdf' })] } })
    fireEvent.click(screen.getByRole('button', { name: '上传并识别' }))
    await screen.findByText('当前资料.pdf')
    fireEvent.click(screen.getByRole('button', { name: '上传并识别' }))
    await waitFor(() => expect(screen.queryByLabelText('粘贴文字信息')).not.toBeInTheDocument())
    expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => String(input).endsWith('/tasks') && (init as RequestInit | undefined)?.method === 'POST')).toHaveLength(1)
  })

  it('keeps files and pasted text in the form when pasted text exceeds the limit', async () => {
    bootstrapTasks = []
    render(<App />)
    await screen.findByLabelText('粘贴文字信息')
    fireEvent.change(screen.getByLabelText('核对资料'), { target: { files: [new File(['pdf'], '当前资料.pdf', { type: 'application/pdf' })] } })
    fireEvent.change(screen.getByLabelText('粘贴文字信息'), { target: { value: '字'.repeat(80_001) } })
    fireEvent.click(screen.getByRole('button', { name: '上传并识别' }))
    expect(screen.getByRole('alert')).toHaveTextContent('粘贴文字不能超过 80,000 个字符。')
    expect(screen.getByLabelText('粘贴文字信息')).toHaveValue('字'.repeat(80_001))
    expect(screen.getByText('当前资料.pdf')).toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => String(input).endsWith('/tasks') && (init as RequestInit | undefined)?.method === 'POST')).toHaveLength(0)
  })

  it('shows driver text checks even before a delivery batch is recognized', async () => {
    bootstrapTasks = [{ ...task, materials: [{ ...material, id: 'driver-text', name: '粘贴文字.txt', mimeType: 'text/plain', kind: 'driver', rows: [], observations: [], textContent: '司机张三，车牌沪A12345', supplementalFields: [{ label: '司机姓名', value: '张三', field: 'driverName' }, { label: '车牌号', value: '沪A12345', field: 'vehiclePlate' }] }], batches: [], checks: [], driverChecks: [{ id: 'driver-name', field: 'driverName', label: '司机姓名', status: 'missing', message: '送货单中未识别司机姓名', sources: [{ fileId: 'driver-text', label: '文字资料', raw: '张三', value: '张三' }] }] }]
    render(<App />)
    expect(await screen.findByText('司机张三，车牌沪A12345')).toBeInTheDocument()
    expect(screen.getAllByText('司机姓名')).toHaveLength(2)
    expect(screen.getByText('文字资料，无原件截图。')).toBeInTheDocument()
    expect(screen.queryByText('尚未识别出有效批次')).not.toBeInTheDocument()
  })

  it('shows a screenshot error when protected image decoding fails', async () => {
    render(<App />)
    const image = await screen.findByRole('img', { name: '批次号，送货单，第 1 页原件截图' })
    fireEvent.error(image)
    await screen.findByText('截图不可用')
  })

  it('retries unavailable screenshots without leaving the workspace', async () => {
    imageFails = true
    render(<App />)
    await screen.findByText('截图不可用')
    fireEvent.click(screen.getByRole('button', { name: '重试加载' }))
    fireEvent.load(await screen.findByRole('img', { name: '批次号，送货单，第 1 页原件截图' }))
    expect(screen.queryByText('截图不可用')).not.toBeInTheDocument()
  })

  it('discards unsubmitted supplemental text when the dialog is canceled', async () => {
    render(<App />)
    const supplement = await screen.findByRole('button', { name: '补充资料' })
    fireEvent.click(supplement)
    fireEvent.change(screen.getByLabelText('粘贴文字信息'), { target: { value: '待提交示例' } })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    fireEvent.click(supplement)
    expect(screen.getByLabelText('粘贴文字信息')).toHaveValue('')
    expect(screen.getByRole('button', { name: '上传并识别' })).toBeDisabled()
  })

  it('keeps prior material when restart session clearing fails', async () => {
    clearFails = true
    render(<App />)
    await screen.findByText('华东 2 月送货单.pdf')
    fireEvent.click(screen.getByRole('button', { name: '重新开始' }))
    await screen.findByText('将清除本次所有附件和核对结果，且无法恢复。')
    const holdConfirmButton = screen.getByRole('button', { name: '清除并重新开始' })
    vi.useFakeTimers()
    try {
      fireEvent.pointerDown(holdConfirmButton, { button: 0, pointerId: 1, pointerType: 'mouse' })
      await act(async () => { await vi.advanceTimersByTimeAsync(950) })
    } finally {
      vi.useRealTimers()
    }
    await within(screen.getByRole('dialog', { name: '重新开始核对' })).findByText('重新开始失败，请重试。')
    expect(screen.getByText('华东 2 月送货单.pdf')).toBeInTheDocument()
  })

  it('keeps a non-dismissible session gate after an upload returns 401 and clears the workspace', async () => {
    render(<App />)
    await screen.findByRole('img', { name: '批次号，送货单，第 1 页原件截图' })
    expect(screen.getByText('华东 2 月送货单.pdf')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '登录已过期' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '补充资料' }))
    fireEvent.change(screen.getByLabelText('粘贴文字信息'), { target: { value: '司机张三，车牌沪A12345' } })

    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ message: '请先登录 PassAuth' }), { status: 401 }))
    fireEvent.click(screen.getByRole('button', { name: '上传并识别' }))

    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/trada/buttercheck/api/tasks/task-1/files', expect.objectContaining({ method: 'POST', credentials: 'include' })))
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/trada/buttercheck/api/session', expect.objectContaining({ method: 'DELETE', headers: expect.objectContaining({ 'X-Buttercheck-Generation': '2' }) })))
    expect(screen.queryByText('华东 2 月送货单.pdf')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('粘贴文字信息')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '补充资料' })).not.toBeInTheDocument()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:evidence')

    const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(within(dialog).getByRole('link', { name: '重新登录' })).toHaveAttribute('href', '/trada/login?next=/trada/buttercheck/')
    expect(within(dialog).queryByRole('button', { name: /关闭|取消/ })).not.toBeInTheDocument()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    fireEvent.click(dialog.closest('.session-expired-backdrop')!)
    expect(screen.getByRole('dialog', { name: '登录已过期' })).toBeVisible()
    expect(screen.queryByRole('button', { name: '上传并识别' })).not.toBeInTheDocument()
  })

  it('keeps logout retry available after the temporary workspace is cleared', async () => {
    logoutFailures = 2
    render(<App />)
    await screen.findByText('华东 2 月送货单.pdf')
    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))
    await screen.findByText('退出登录失败，请重试。')
    expect(screen.queryByText('华东 2 月送货单.pdf')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试退出' }))
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([input, init]) => String(input).endsWith('/auth/logout') && (init as RequestInit | undefined)?.method === 'POST')).toHaveLength(2))
    expect(screen.getByRole('button', { name: '重试退出' })).toBeInTheDocument()
  })

  it('clears rendered material and sends the captured generation on pagehide', async () => {
    render(<App />)
    await screen.findByText('华东 2 月送货单.pdf')
    window.dispatchEvent(new Event('pagehide'))
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.find(([input, init]) => String(input).endsWith('/session') && (init as RequestInit | undefined)?.keepalive === true)?.[1]).toMatchObject({ headers: { 'X-Buttercheck-Generation': '2' } }))
    expect(screen.queryByText('华东 2 月送货单.pdf')).not.toBeInTheDocument()
  })

  it('drops an older local workspace when another tab starts a newer generation', async () => {
    render(<App />)
    await screen.findByText('华东 2 月送货单.pdf')
    const channel = FakeBroadcastChannel.instances[0]
    channel.onmessage?.({ data: { type: 'buttercheck:session-restarted', generation: 3 } } as MessageEvent)
    await screen.findByText('核对已在其他页面重新开始，请重新加载。')
    expect(screen.queryByText('华东 2 月送货单.pdf')).not.toBeInTheDocument()
  })

  it('drops stale local data on a server-declared generation invalidation', async () => {
    render(<App />)
    await screen.findByText('华东 2 月送货单.pdf')
    window.dispatchEvent(new CustomEvent(BUTTERCHECK_WORKSPACE_INVALID_EVENT, { detail: { generation: 2 } }))
    await screen.findByText('当前核对页面已失效，请重新加载。')
    expect(screen.queryByText('华东 2 月送货单.pdf')).not.toBeInTheDocument()
  })

  it('does not clear a newer workspace for an invalidation from an older request generation', async () => {
    render(<App />)
    await screen.findByText('华东 2 月送货单.pdf')
    window.dispatchEvent(new CustomEvent(BUTTERCHECK_WORKSPACE_INVALID_EVENT, { detail: { generation: 1 } }))
    expect(screen.getByText('华东 2 月送货单.pdf')).toBeInTheDocument()
  })
})
