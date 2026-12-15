import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { api, ApiError, SESSION_EXPIRED_EVENT } from './api'
import { makeTemplate, type Catalog, type Template } from './model'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'

vi.mock('./api', async importOriginal => ({
  ...await importOriginal<typeof import('./api')>(),
  api: { authorizePrint: vi.fn().mockResolvedValue({ authorized: true }), bootstrap: vi.fn(), template: vi.fn(), catalog: vi.fn(), save: vi.fn(), refreshPassAuthSession: vi.fn(), logout: vi.fn() },
  toast: vi.fn(),
}))

const emptyCatalog: Catalog = { entities: [], contacts: [] }

it('keeps every manifest App available in the mobile switcher and marks Label as current', async () => {
  await renderEditor()
  fireEvent.click(screen.getByRole('button', { name: '打开所有应用' }))
  const menu = document.querySelector('.mobile-app-switch-panel')!
  const options = appSwitchOptionsFor('label')
  expect(within(menu as HTMLElement).getAllByRole('link')).toHaveLength(options.length + 2)
  expect(within(menu as HTMLElement).getByRole('link', { name: /应用选择/ })).toHaveAttribute('href', '/trada/')
  const flowLink = within(menu as HTMLElement).getByRole('link', { name: 'Flow 工作流' })
  expect(flowLink).toHaveAttribute('href', '/trada/?view=workflow')
  expect(flowLink).toHaveTextContent('工作流')
  expect(flowLink).toHaveTextContent('Flow')
  for (const option of options) {
    const link = within(menu as HTMLElement).getByRole('link', { name: `${option.label} ${option.description}` })
    expect(link).toHaveAttribute('href', option.href)
    expect(link).toHaveTextContent(option.label)
    if (option.current) { expect(link).toHaveAttribute('aria-current', 'page'); expect(link).toHaveClass('mobile-menu__item--active') }
    else expect(link).not.toHaveAttribute('aria-current')
  }
})

it('opens the shared login redirect when bootstrap reports an unauthenticated session', async () => {
  vi.mocked(api.bootstrap).mockRejectedValue(new ApiError('请先登录 PassAuth', 401))
  render(<App />)
  expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '使用 PassAuth 登录' })).toHaveAttribute('href', '/trada/login?next=/trada/label/')
  expect(screen.queryByText('请先登录 PassAuth。')).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: '前往登录' })).not.toBeInTheDocument()
  expect(api.template).not.toHaveBeenCalled()
  expect(api.catalog).not.toHaveBeenCalled()
})

it('keeps service errors visible instead of redirecting to login', async () => {
  vi.mocked(api.bootstrap).mockRejectedValue(new ApiError('服务暂不可用', 503))
  render(<App />)
  expect(await screen.findByText('服务暂不可用')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '刷新页面' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'PassAuth 登录' })).not.toBeInTheDocument()
})

it('keeps the session gate non-dismissible and blocks editor actions after a save returns 401', async () => {
  await renderEditor()
  changeSampleName('过期前的标签草稿')
  const saveButton = screen.getByRole('button', { name: '保存' })
  expect(saveButton).toBeEnabled()
  expect(screen.queryByRole('dialog', { name: '登录已过期' })).not.toBeInTheDocument()

  // Keep the real save adapter so the HTTP 401 must travel through the app event and shared guard.
  const actual = await vi.importActual<typeof import('./api')>('./api')
  vi.mocked(api.save).mockImplementationOnce(actual.api.save)
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ message: '请先登录 PassAuth' }), { status: 401 }))
  try {
    fireEvent.click(saveButton)

    const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
    expect(fetchMock).toHaveBeenCalledWith('/trada/label/api/template', expect.objectContaining({ method: 'PUT', credentials: 'include' }))
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(within(dialog).getByRole('link', { name: '重新登录' })).toHaveAttribute('href', '/trada/login?next=%2Ftrada%2Flabel%2F')
    expect(within(dialog).queryByRole('button', { name: /关闭|取消/ })).not.toBeInTheDocument()

    fireEvent.keyDown(dialog, { key: 'Escape' })
    fireEvent.click(dialog.closest('.session-expired-backdrop')!)
    expect(screen.getByRole('dialog', { name: '登录已过期' })).toBeVisible()

    fireEvent.click(saveButton)
    fireEvent.click(screen.getByRole('button', { name: '复制当前样品' }))
    fireEvent.click(screen.getByRole('button', { name: '打印 / 导出 PDF' }))
    expect(fireEvent.keyDown(screen.getByLabelText('样品名称'), { key: 'a' })).toBe(false)
    expect(api.save).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('样品名称')).toHaveValue('过期前的标签草稿')
    expect(screen.queryByRole('button', { name: '切换到样品 2' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '打印 / 导出 PDF' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'PassAuth 登录' })).not.toBeInTheDocument()
  } finally {
    fetchMock.mockRestore()
  }
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input === '/trada/passauth/api/auth/preferences/theme' && init?.method === 'GET') {
      return Response.json({ theme: 'turquoise', revision: 0 })
    }
    throw new Error(`Unexpected Label test request: ${String(input)}`)
  })
  window.history.replaceState(null, '', '/trada/label/?filter=mine#latest')
  vi.mocked(api.bootstrap).mockResolvedValue({ actor: { authUserId: 'label-qa', displayName: 'QA', isPlatformAdmin: false } })
  vi.mocked(api.template).mockResolvedValue({ template: null, version: 0 })
  vi.mocked(api.catalog).mockResolvedValue(emptyCatalog)
})

afterEach(() => { vi.unstubAllGlobals() })

async function renderEditor(template: Template | null = null) {
  vi.mocked(api.template).mockResolvedValue({ template, version: template ? 2 : 0 })
  render(<App />)
  await screen.findByRole('button', { name: '添加字段' })
}

function selectBorder(name: string) {
  fireEvent.click(screen.getByRole('combobox', { name: '选择标签边框' }))
  fireEvent.click(screen.getByRole('option', { name }))
}

function changeSampleName(value: string) {
  fireEvent.change(screen.getByLabelText('样品名称'), { target: { value } })
}

function selectSample(name: string) {
  fireEvent.click(screen.getByRole('combobox', { name: '选择当前样品' }))
  fireEvent.click(screen.getByRole('option', { name }))
}

async function openOutput() {
  fireEvent.click(screen.getByRole('button', { name: '打印 / 导出 PDF' }))
  return screen.findByRole('dialog', { name: '打印 / 导出 PDF' })
}

it('returns to the custom field option after adding a unique built-in field', async () => {
  const template = makeTemplate()
  await renderEditor({ ...template, fields: template.fields.filter(field => field.kind !== 'notes') })
  const choice = screen.getByRole('combobox', { name: '选择添加字段' })
  const add = screen.getByRole('button', { name: '添加字段' })
  fireEvent.click(choice)
  fireEvent.click(screen.getByRole('option', { name: '备注' }))
  fireEvent.click(add)
  expect(screen.getByRole('region', { name: '备注字段' })).toBeInTheDocument()
  expect(add).toBeEnabled()
  fireEvent.click(add)
  expect(screen.getByRole('region', { name: '自定义输入框字段' })).toBeInTheDocument()
})

it('keeps the current navigation value in the URL while editing daily sample fields and saving the current template', async () => {
  vi.mocked(api.save).mockResolvedValue({ template: makeTemplate(), version: 1 })
  await renderEditor()
  expect(window.location.search).toBe('?filter=mine&view=editor')
  expect(window.location.hash).toBe('#latest')

  changeSampleName('桂花乌龙')
  fireEvent.change(screen.getByLabelText('储存方式'), { target: { value: '阴凉干燥处保存' } })
  expect(screen.queryByRole('button', { name: '编辑字段' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('combobox', { name: '选择添加字段' }))
  fireEvent.click(screen.getByRole('option', { name: '自定义输入框' }))
  fireEvent.click(screen.getByRole('button', { name: '添加字段' }))
  expect(screen.getByRole('region', { name: '自定义输入框字段' })).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('自定义输入框字段名称'), { target: { value: '口味' } })
  fireEvent.change(screen.getByLabelText('口味'), { target: { value: '原味' } })

  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  await waitFor(() => expect(api.save).toHaveBeenCalledWith(expect.objectContaining({
    fields: expect.arrayContaining([
      expect.objectContaining({ kind: 'title', value: '桂花乌龙' }),
      expect.objectContaining({ kind: 'storage', value: '阴凉干燥处保存' }),
      expect.objectContaining({ kind: 'custom' }),
    ]),
  }), 0))
})

it('opens the print/PDF dialog and only invokes native printing from its final action', async () => {
  const print = vi.spyOn(window, 'print').mockImplementation(() => undefined)
  await renderEditor()
  expect(print).not.toHaveBeenCalled()
  const dialog = await openOutput()
  expect(within(dialog).getByText(/A4 纵向/)).toBeInTheDocument()
  expect(within(dialog).queryByText('输出确认')).not.toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: '打印 / 导出 PDF' })).toBeEnabled()
  expect(print).not.toHaveBeenCalled()

  fireEvent.click(within(dialog).getByRole('button', { name: '打印 / 导出 PDF' }))
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1))
  print.mockRestore()
})

it('keeps independently edited and cloned samples isolated', async () => {
  await renderEditor()
  changeSampleName('样品 A')
  fireEvent.click(screen.getByRole('button', { name: '新建样品' }))
  changeSampleName('样品 B')
  fireEvent.click(screen.getByRole('button', { name: '复制当前样品' }))
  changeSampleName('样品 C')

  selectSample('2. 样品 B')
  expect(screen.getByLabelText('样品名称')).toHaveValue('样品 B')
  selectSample('1. 样品 A')
  expect(screen.getByLabelText('样品名称')).toHaveValue('样品 A')
  selectSample('3. 样品 C')
  expect(screen.getByLabelText('样品名称')).toHaveValue('样品 C')
})

it('retains independently entered samples when changing modes and repeats the first sample in same-content mode', async () => {
  await renderEditor()
  changeSampleName('样品 A')
  fireEvent.click(screen.getByRole('button', { name: '新建样品' }))
  changeSampleName('样品 B')
  fireEvent.click(screen.getByRole('button', { name: '相同内容密铺' }))
  expect(screen.getByRole('checkbox', { name: '密铺一页' })).toBeInTheDocument()
  expect(Array.from(document.querySelectorAll('.label-card-title')).map((card) => card.textContent)).toEqual(Array(8).fill('样品 A'))

  fireEvent.click(screen.getByRole('button', { name: '每张不同' }))
  selectSample('2. 样品 B')
  expect(screen.getByLabelText('样品名称')).toHaveValue('样品 B')
})

it('blocks the final print action when an additional sample has invalid dates', async () => {
  const template = makeTemplate()
  template.additionalLabels = [{
    id: 'invalid-second',
    fields: template.fields.map((field) => field.kind === 'productionDate' ? { ...field, value: '2026-02-30' } : { ...field }),
    expiry: { ...template.expiry },
  }]
  await renderEditor(template)
  const dialog = await openOutput()
  expect(within(dialog).getByText('请填写有效的生产日期。')).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: '打印 / 导出 PDF' })).toBeDisabled()
})

it('does not expose the editor to an account lacking module access', async () => {
  vi.mocked(api.bootstrap).mockRejectedValue(new ApiError('未授权', 403))
  render(<App />)
  await screen.findByText('尚未开通 Label 访问权限')
  expect(screen.queryByRole('button', { name: '编辑字段' })).not.toBeInTheDocument()
  expect(api.catalog).not.toHaveBeenCalled()
})

it('blocks printing when a catalog source is unavailable', async () => {
  const template = makeTemplate()
  template.fields[1] = { ...template.fields[1], value: '旧主体', sourceId: 'missing', sourceVersion: 1 }
  await renderEditor(template)
  expect(screen.getByText('已选资料不再可用或未能加载，请重新选择后打印。')).toBeInTheDocument()
  const dialog = await openOutput()
  expect(within(dialog).getByRole('button', { name: '打印 / 导出 PDF' })).toBeDisabled()
})

it('requires refreshing a stale source in an additional sample before printing', async () => {
  const template = makeTemplate()
  template.additionalLabels = [{
    id: 'second',
    fields: template.fields.map((field) => field.kind === 'company' ? { ...field, value: '旧主体', sourceId: 'entity', sourceVersion: 1 } : { ...field }),
    expiry: { ...template.expiry },
  }]
  vi.mocked(api.catalog).mockResolvedValue({ entities: [{ id: 'entity', version: 2, name: '新主体', usage: ['我方主体'] }], contacts: [] })
  await renderEditor(template)
  expect(screen.getByText('所选 Folio 资料已更新，请点击「更新所选资料」后重新打印。')).toBeInTheDocument()
  selectSample('2. 样品')
  fireEvent.click(screen.getByRole('button', { name: '更新所选资料' }))
  expect(screen.queryByText('所选 Folio 资料已更新，请点击「更新所选资料」后重新打印。')).not.toBeInTheDocument()
  expect(within(await openOutput()).getByRole('button', { name: '打印 / 导出 PDF' })).toBeEnabled()
})

it('validates catalog sources in samples after the first one', async () => {
  const template = makeTemplate()
  template.additionalLabels = [{
    id: 'second',
    fields: template.fields.map((field) => field.kind === 'company' ? { ...field, value: '失效主体', sourceId: 'missing-second', sourceVersion: 1 } : { ...field }),
    expiry: { ...template.expiry },
  }]
  await renderEditor(template)
  expect(screen.getByText('已选资料不再可用或未能加载，请重新选择后打印。')).toBeInTheDocument()
  expect(within(await openOutput()).getByRole('button', { name: '打印 / 导出 PDF' })).toBeDisabled()
})

it('refreshes catalog data immediately before printing and rejects a concurrent source edit', async () => {
  const template = makeTemplate()
  template.fields[1] = { ...template.fields[1], value: '原主体', sourceId: 'entity', sourceVersion: 1 }
  vi.mocked(api.catalog)
    .mockResolvedValueOnce({ entities: [{ id: 'entity', version: 1, name: '原主体', usage: ['我方主体'] }], contacts: [] })
    .mockResolvedValue({ entities: [{ id: 'entity', version: 2, name: '新主体', usage: ['我方主体'] }], contacts: [] })
  const print = vi.spyOn(window, 'print').mockImplementation(() => undefined)
  await renderEditor(template)
  const dialog = await openOutput()
  fireEvent.click(within(dialog).getByRole('button', { name: '打印 / 导出 PDF' }))
  await screen.findAllByText('所选 Folio 资料已更新，请点击「更新所选资料」后重新打印。')
  expect(print).not.toHaveBeenCalled()
  print.mockRestore()
})

it('cancels a pending print preflight when the session expires before its catalog response', async () => {
  const pendingCatalog = deferred<Catalog>()
  const print = vi.spyOn(window, 'print').mockImplementation(() => undefined)
  await renderEditor()
  await waitFor(() => expect(api.catalog).toHaveBeenCalledTimes(1))
  vi.mocked(api.catalog).mockImplementationOnce(() => pendingCatalog.promise)

  const dialog = await openOutput()
  fireEvent.click(within(dialog).getByRole('button', { name: '打印 / 导出 PDF' }))
  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
  pendingCatalog.resolve(emptyCatalog)

  await waitFor(() => expect(print).not.toHaveBeenCalled())
  expect(document.body.querySelector('.label-print-root')).toBeNull()
  print.mockRestore()
})

it('cancels a pending print preflight when returning to the editor', async () => {
  const pendingCatalog = deferred<Catalog>()
  const print = vi.spyOn(window, 'print').mockImplementation(() => undefined)
  await renderEditor()
  await waitFor(() => expect(api.catalog).toHaveBeenCalledTimes(1))
  vi.mocked(api.catalog).mockImplementationOnce(() => pendingCatalog.promise)

  const dialog = await openOutput()
  fireEvent.click(within(dialog).getByRole('button', { name: '打印 / 导出 PDF' }))
  fireEvent.click(within(dialog).getByRole('button', { name: '返回编辑' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '打印 / 导出 PDF' })).not.toBeInTheDocument())
  pendingCatalog.resolve(emptyCatalog)

  await waitFor(() => expect(print).not.toHaveBeenCalled())
  expect(document.body.querySelector('.label-print-root')).toBeNull()
  print.mockRestore()
})

it('does not let an older cancelled preflight revoke a later print attempt', async () => {
  const firstCatalog = deferred<Catalog>()
  const secondCatalog = deferred<Catalog>()
  const print = vi.spyOn(window, 'print').mockImplementation(() => undefined)
  await renderEditor()
  await waitFor(() => expect(api.catalog).toHaveBeenCalledTimes(1))
  vi.mocked(api.catalog)
    .mockImplementationOnce(() => firstCatalog.promise)
    .mockImplementationOnce(() => secondCatalog.promise)

  const firstDialog = await openOutput()
  fireEvent.click(within(firstDialog).getByRole('button', { name: '打印 / 导出 PDF' }))
  fireEvent.click(within(firstDialog).getByRole('button', { name: '返回编辑' }))
  const secondDialog = await openOutput()
  fireEvent.click(within(secondDialog).getByRole('button', { name: '打印 / 导出 PDF' }))
  firstCatalog.resolve(emptyCatalog)
  await waitFor(() => expect(print).not.toHaveBeenCalled())

  secondCatalog.resolve(emptyCatalog)
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1))
  print.mockRestore()
})

it('mounts printable labels only during an authorized native print', async () => {
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    window.dispatchEvent(new Event('beforeprint'))
    expect(document.body.querySelector('.label-print-root')).toHaveAttribute('data-print-authorized', 'true')
    window.dispatchEvent(new Event('afterprint'))
  })
  await renderEditor()
  expect(document.body.querySelector('.label-print-root')).toBeNull()
  window.dispatchEvent(new Event('beforeprint'))
  expect(document.body.querySelector('.label-print-root')).toBeNull()

  const dialog = await openOutput()
  fireEvent.click(within(dialog).getByRole('button', { name: '打印 / 导出 PDF' }))
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(document.body.querySelector('.label-print-root')).toBeNull())
  print.mockRestore()
})

it('recovers from an unfinished copy count when switching to independent samples', async () => {
  await renderEditor()
  fireEvent.click(screen.getByRole('button', { name: '相同内容密铺' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '密铺一页' }))
  fireEvent.change(screen.getByLabelText('打印数量'), { target: { value: '0' } })
  expect(screen.getByText('打印数量须为 1–500 的整数。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '每张不同' }))
  expect(screen.getByRole('button', { name: '保存' })).toBeEnabled()
  const next = await openOutput()
  expect(within(next).getByRole('button', { name: '打印 / 导出 PDF' })).toBeEnabled()
})

it('recovers from an unfinished copy count when returning to full-page tiling', async () => {
  await renderEditor()
  fireEvent.click(screen.getByRole('button', { name: '相同内容密铺' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '密铺一页' }))
  fireEvent.change(screen.getByLabelText('打印数量'), { target: { value: '0' } })
  fireEvent.click(screen.getByRole('checkbox', { name: '密铺一页' }))
  expect(screen.queryByLabelText('打印数量')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '保存' })).toBeEnabled()
  const dialog = await openOutput()
  expect(within(dialog).getByRole('button', { name: '打印 / 导出 PDF' })).toBeEnabled()
})

it('sets margins, grid and visible border styles before preview and prints that exact layout', async () => {
  await renderEditor()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'A4 版式' })).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('四边留白（mm）'), { target: { value: '20' } })
  fireEvent.change(screen.getByLabelText('行数'), { target: { value: '3' } })
  selectBorder('虚线框')
  const preview = screen.getByRole('region', { name: 'A4 第 1 页' })
  expect(preview).toHaveStyle({ padding: '20mm' })
  expect(preview.querySelector('.label-card')).toHaveStyle({ borderStyle: 'dashed' })
  expect(screen.getByRole('combobox', { name: '选择标签边框' })).toHaveTextContent('虚线框')
  selectBorder('无边框')
  expect(preview.querySelector('.label-card')).toHaveStyle({ borderStyle: 'none' })
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    expect(document.querySelector('.label-print-root .label-paper')).toHaveStyle({ padding: '20mm' })
    expect(document.querySelector('.label-print-root .label-card')).toHaveStyle({ borderStyle: 'none' })
  })
  const dialog = await openOutput()
  expect(within(dialog).queryByRole('spinbutton')).not.toBeInTheDocument()
  expect(within(dialog).getByText('A4 纵向，2 列 × 3 行，1 张，1 页')).toBeInTheDocument()
  fireEvent.click(within(dialog).getByRole('button', { name: '打印 / 导出 PDF' }))
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1))
  print.mockRestore()
})

it('loads saved page settings and border selection before opening any output dialog', async () => {
  const template = makeTemplate()
  template.layout = { ...template.layout, margin: 12, gap: 2, rows: 3, border: 'dashed', cropMarks: undefined }
  await renderEditor(template)
  expect(screen.getByLabelText('四边留白（mm）')).toHaveValue('12')
  expect(screen.getByLabelText('标签间距（mm）')).toHaveValue('2')
  expect(screen.getByRole('combobox', { name: '选择标签边框' })).toHaveTextContent('虚线框')
  expect(screen.getByRole('region', { name: 'A4 第 1 页' })).toHaveStyle({ padding: '12mm', gap: '2mm' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})


it('preserves double and rounded borders in print without preview cutting marks', async () => {
  await renderEditor()
  selectBorder('双线框')
  fireEvent.click(screen.getByRole('checkbox', { name: '圆角边框' }))
  const preview = screen.getByRole('region', { name: 'A4 第 1 页' })
  expect(preview).toHaveStyle({ gap: '3mm' })
  expect(preview.querySelector('.label-card')).toHaveStyle({ borderStyle: 'double', borderWidth: '0.8mm', borderRadius: '2mm' })
  expect(preview.querySelector('.label-crop-marks path')).toHaveAttribute('d')
  fireEvent.change(screen.getByLabelText('文字大小（%）'), { target: { value: '50' } })
  expect(preview.querySelector('.label-card')).toHaveStyle({ borderWidth: '0.8mm', borderRadius: '2mm' })
  let printed: Element | null = null
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    printed = document.querySelector('.label-print-root')!.cloneNode(true) as Element
  })
  const dialog = await openOutput()
  fireEvent.click(within(dialog).getByRole('button', { name: '打印 / 导出 PDF' }))
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1))
  expect(printed!.querySelector('.label-card')).toHaveStyle({ borderStyle: 'double', borderWidth: '0.8mm', borderRadius: '2mm' })
  expect(printed!.querySelector('.label-crop-marks')).toBeNull()
  print.mockRestore()
})

it('keeps cutting marks for borderless labels and makes insufficient gutters actionable', async () => {
  await renderEditor()
  selectBorder('无边框')
  expect(screen.getByRole('checkbox', { name: '圆角边框' })).toBeDisabled()
  expect(document.querySelector('.label-crop-marks')).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('标签间距（mm）'), { target: { value: '0' } })
  expect(screen.getByText('显示裁切标记时，标签间距和四边留白均须至少 3 mm。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '留出裁切空间' }))
  expect(screen.getByLabelText('标签间距（mm）')).toHaveValue('3')
  expect(document.querySelector('.label-crop-marks')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('checkbox', { name: '显示裁切参考线' }))
  expect(document.querySelector('.label-crop-marks')).not.toBeInTheDocument()
})


it('preserves legacy physical dimensions when changing borders, gutters and margins until rows or columns change', async () => {
  const template = makeTemplate()
  template.layout = { ...template.layout, width: 80, height: 50, columns: undefined, rows: undefined, cropMarks: undefined, gap: 0 }
  await renderEditor(template)
  fireEvent.click(screen.getByRole('button', { name: '留出裁切空间' }))
  fireEvent.change(screen.getByLabelText('四边留白（mm）'), { target: { value: '12' } })
  selectBorder('双线框')
  expect(screen.getByRole('region', { name: 'A4 第 1 页' })).toHaveStyle({ gridTemplateColumns: 'repeat(2, 80mm)', gridAutoRows: '50mm', gap: '3mm' })
  fireEvent.change(screen.getByLabelText('标签缩放（%）'), { target: { value: '50' } })
  expect(screen.getByRole('region', { name: 'A4 第 1 页' })).toHaveStyle({ gridTemplateColumns: 'repeat(4, 40mm)', gridAutoRows: '25mm' })
  fireEvent.change(screen.getByLabelText('列数'), { target: { value: '2' } })
  expect(screen.getByLabelText('文字大小（%）')).toBeInTheDocument()
  expect(screen.queryByLabelText('标签缩放（%）')).not.toBeInTheDocument()
})


it('updates every preview page, cell size and crop mark immediately while spacing is edited', async () => {
  const template = makeTemplate()
  template.contentMode = 'same'
  template.layout = { ...template.layout, fillPage: false, copies: 17 }
  await renderEditor(template)
  const oldPaths = Array.from(document.querySelectorAll('.label-preview .label-crop-marks path'), el => el.getAttribute('d'))
  expect(oldPaths).toHaveLength(3)
  fireEvent.change(screen.getByLabelText('标签间距（mm）'), { target: { value: '5' } })
  const pages = screen.getAllByRole('region', { name: /A4 第/ })
  expect(pages).toHaveLength(3)
  for (const page of pages) expect(page).toHaveStyle({ gap: '5mm', gridTemplateColumns: 'repeat(2, 92.5mm)', gridAutoRows: '65.5mm' })
  expect(pages.map(el => el.querySelectorAll('.label-card').length)).toEqual([8,8,1])
  const newPaths = pages.map(el => el.querySelector('.label-crop-marks path')?.getAttribute('d'))
  newPaths.forEach((path,i) => expect(path).not.toBe(oldPaths[i]))
  expect(api.save).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('标签间距（mm）'), { target: { value: '2' } })
  expect(screen.getAllByRole('region', { name: /A4 第/ })).toHaveLength(3)
  for (const page of pages) expect(page).toHaveStyle({ gap: '2mm', gridTemplateColumns: 'repeat(2, 94mm)', gridAutoRows: '67.75mm' })
  expect(document.querySelector('.label-crop-marks')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
  const dialog = await openOutput()
  expect(within(dialog).getByRole('button', { name: '打印 / 导出 PDF' })).toBeDisabled()
  fireEvent.click(within(dialog).getByRole('button', { name: '返回编辑' }))
  fireEvent.change(screen.getByLabelText('标签间距（mm）'), { target: { value: '3.5' } })
  for (const page of pages) expect(page).toHaveStyle({ gap: '3.5mm', gridTemplateColumns: 'repeat(2, 93.25mm)', gridAutoRows: '66.625mm' })
  expect(document.querySelectorAll('.label-crop-marks')).toHaveLength(3)
  let printed: Element | null = null
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    printed = document.querySelector('.label-print-root')!.cloneNode(true) as Element
  })
  fireEvent.click(within(await openOutput()).getByRole('button', { name: '打印 / 导出 PDF' }))
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1))
  const output = printed!.querySelectorAll('.label-paper')
  expect(output).toHaveLength(3)
  output.forEach(page => {
    expect(page).toHaveStyle({ gap: '3.5mm' })
    expect(page.querySelector('.label-crop-marks')).toBeNull()
  })
  print.mockRestore()
})


it('copies common content in a batch and keeps each sample independently editable', async () => {
  const template = makeTemplate()
  template.fields.find(f => f.kind === 'company')!.sourceId = 'entity-qa'
  template.fields.find(f => f.kind === 'company')!.sourceVersion = 3
  template.fields.find(f => f.kind === 'company')!.value = '样品公司'
  template.expiry = { mode: 'date', date: '2027-09-28', amount: 12, unit: 'months' }
  await renderEditor(template)
  changeSampleName('共同样品')
  fireEvent.change(screen.getByLabelText('新增份数'), { target: { value: '2' } })
  fireEvent.click(screen.getByRole('button', { name: '批量复制当前样品' }))
  expect(screen.getByLabelText('样品名称')).toHaveValue('共同样品')
  changeSampleName('独立样品')
  selectSample('3. 共同样品')
  expect(screen.getByLabelText('样品名称')).toHaveValue('共同样品')
  selectSample('1. 共同样品')
  expect(screen.getByLabelText('样品名称')).toHaveValue('共同样品')
  vi.mocked(api.save).mockResolvedValue({ template, version: 3 })
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  await waitFor(() => expect(api.save).toHaveBeenCalled())
  const saved = vi.mocked(api.save).mock.calls[0][0]
  expect(saved.additionalLabels).toHaveLength(2)
  expect(new Set(saved.additionalLabels!.map(c => c.id)).size).toBe(2)
  for (const content of saved.additionalLabels!) {
    expect(content.expiry).toEqual(template.expiry)
    expect(content.fields.find(f => f.kind === 'company')).toMatchObject({ sourceId: 'entity-qa', sourceVersion: 3, value: '样品公司' })
  }
  fireEvent.change(screen.getByLabelText('新增份数'), { target: { value: '48' } })
  expect(screen.getByRole('button', { name: '批量复制当前样品' })).toBeDisabled()
  fireEvent.change(screen.getByLabelText('新增份数'), { target: { value: '0' } })
  expect(screen.getByRole('button', { name: '批量复制当前样品' })).toBeDisabled()
})

it('shows crop guides in the editor but excludes them and selection outlines from print output', async () => {
  let printed: Element | null = null
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    printed = document.querySelector('.label-print-root')!.cloneNode(true) as Element
  })
  await renderEditor()
  expect(document.querySelector('.label-crop-marks')).not.toBeNull()
  const dialog = await openOutput()
  fireEvent.click(within(dialog).getByRole('button', { name: '打印 / 导出 PDF' }))
  await waitFor(() => expect(print).toHaveBeenCalledOnce())
  expect(printed!.querySelector('.label-card')).not.toBeNull()
  expect(printed!.querySelector('.label-crop-marks')).toBeNull()
  expect(printed!.querySelector('.label-card-selected')).toBeNull()
  print.mockRestore()
})


it('switches samples from the canvas and selector and restores the saved URL selection', async () => {
  const template = makeTemplate()
  template.additionalLabels = [{ id: 'second', fields: template.fields.map(f => ({...f, value: f.kind === 'title' ? '第二份样品' : f.value})), expiry: {...template.expiry} }]
  window.history.replaceState(null, '', '/trada/label/?view=editor&sample=2&filter=mine#latest')
  await renderEditor(template)
  expect(screen.getByLabelText('样品名称')).toHaveValue('第二份样品')
  expect(screen.getByRole('button', {name:'编辑样品 2'})).toHaveAttribute('aria-pressed','true')
  expect(screen.queryByRole('navigation', { name: '切换样品' })).not.toBeInTheDocument()
  selectSample('1. 样品')
  expect(screen.getByLabelText('样品名称')).toHaveValue('样品')
  expect(window.location.search).toBe('?view=editor&filter=mine')
  fireEvent.click(screen.getByRole('button', {name:'编辑样品 2'}))
  expect(new URLSearchParams(window.location.search).get('sample')).toBe('2')
  expect(window.location.hash).toBe('#latest')
})

it('exposes field names inline while keeping reorder and removal in a small row menu', async () => {
  await renderEditor()
  const name = screen.getByLabelText('储存方式字段名称')
  fireEvent.change(name, {target:{value:'保存方式'}})
  fireEvent.click(screen.getByRole('button', {name:'保存方式字段操作'}))
  let menu = screen.getByRole('menu', {name:'保存方式字段操作'})
  fireEvent.click(within(menu).getByRole('menuitem', {name:'上移'}))
  const fields = Array.from(document.querySelectorAll('.label-field')).map(el => el.getAttribute('aria-label'))
  expect(fields.indexOf('储存方式字段')).toBeLessThan(fields.indexOf('有效期字段'))
  fireEvent.click(screen.getByRole('button', {name:'保存方式字段操作'}))
  menu = screen.getByRole('menu', {name:'保存方式字段操作'})
  fireEvent.click(within(menu).getByRole('menuitem', {name:'删除字段'}))
  expect(screen.queryByLabelText('储存方式字段名称')).not.toBeInTheDocument()
})

it('saves and prints temporary source text without retaining the previous Folio identity', async () => {
  const template = makeTemplate()
  template.fields = template.fields.map(field => field.kind === 'company' ? {...field,value:'旧公司',sourceId:'missing',sourceVersion:1} : field)
  vi.mocked(api.catalog).mockResolvedValue({entities:[{id:'entity',version:3,name:'资料公司',usage:['我方主体']}],contacts:[]})
  vi.mocked(api.save).mockImplementation(async value => ({template:value,version:3}))
  const print = vi.spyOn(window,'print').mockImplementation(() => undefined)
  await renderEditor(template)
  fireEvent.change(screen.getByLabelText('公司'), {target:{value:'临时公司'}})
  fireEvent.change(screen.getByLabelText('联系人'), {target:{value:'临时联系人 123'}})
  fireEvent.change(screen.getByLabelText('生产商'), {target:{value:'临时生产商'}})
  fireEvent.click(screen.getByRole('button',{name:'复制当前样品'}))
  fireEvent.change(screen.getByLabelText('公司'), {target:{value:'另一临时公司'}})
  fireEvent.click(screen.getByRole('button',{name:'保存'}))
  await waitFor(() => expect(api.save).toHaveBeenCalled())
  const saved = vi.mocked(api.save).mock.calls[0][0]
  expect(saved.fields.find(f => f.kind === 'company')).toMatchObject({value:'临时公司',sourceId:undefined,sourceVersion:undefined})
  expect(saved.additionalLabels?.[0].fields.find(f => f.kind === 'company')).toMatchObject({value:'另一临时公司',sourceId:undefined,sourceVersion:undefined})
  const dialog = await openOutput()
  fireEvent.click(within(dialog).getByRole('button',{name:'打印 / 导出 PDF'}))
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1))
  print.mockRestore()
})

it('saves the specific phone selected by role for a contact', async () => {
  vi.mocked(api.catalog).mockResolvedValue({
    entities: [{ id: 'entity', version: 3, name: '资料公司', usage: ['我方主体'] }],
    contacts: [
      { id: 'sales', version: 2, name: '示例联系人', role: '销售', phone: '00000001', entityId: 'entity', entityVersion: 3 },
      { id: 'quality', version: 2, name: '示例联系人', role: '质量', phone: '00000002', entityId: 'entity', entityVersion: 3 },
    ],
  })
  vi.mocked(api.save).mockImplementation(async value => ({ template: value, version: 1 }))
  await renderEditor()
  fireEvent.click(screen.getByRole('combobox', { name: '选择联系人资料' }))
  expect(await screen.findByRole('option', { name: /示例联系人（销售） 00000001/ })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('option', { name: /示例联系人（质量） 00000002/ }))
  expect(screen.getByRole('textbox', { name: '联系人' })).toHaveValue('示例联系人 00000002')
  fireEvent.click(screen.getByRole('button', { name: '保存' }))
  await waitFor(() => expect(api.save).toHaveBeenCalled())
  expect(vi.mocked(api.save).mock.calls[0][0].fields.find(field => field.kind === 'contact'))
    .toMatchObject({ sourceId: 'quality', sourceVersion: 2, value: '示例联系人 00000002' })
})

it('can bind a Folio selection again after temporary typing', async () => {
  vi.mocked(api.catalog).mockResolvedValue({entities:[{id:'entity',version:3,name:'资料公司',usage:['我方主体']}],contacts:[]})
  vi.mocked(api.save).mockImplementation(async value => ({template:value,version:1}))
  await renderEditor()
  fireEvent.change(screen.getByLabelText('公司'), {target:{value:'临时公司'}})
  fireEvent.click(screen.getByRole('combobox',{name:'选择公司资料'}))
  fireEvent.click(await screen.findByRole('option',{name:'待编号，资料公司'}))
  expect(screen.getByRole('textbox', {name:'公司'})).toHaveValue('资料公司')
  fireEvent.click(screen.getByRole('button',{name:'保存'}))
  await waitFor(() => expect(api.save).toHaveBeenCalled())
  expect(vi.mocked(api.save).mock.calls[0][0].fields.find(f => f.kind === 'company')).toMatchObject({value:'资料公司',sourceId:'entity',sourceVersion:3})
})

it('supports arrow navigation and returns focus when closing the field menu', async () => {
  await renderEditor()
  const trigger = screen.getByRole('button', {name:'公司字段操作'})
  fireEvent.click(trigger)
  const up = await screen.findByRole('menuitem', {name:'上移'})
  await waitFor(() => expect(up).toHaveFocus())
  fireEvent.keyDown(up, {key:'ArrowDown'})
  expect(screen.getByRole('menuitem', {name:'下移'})).toHaveFocus()
  fireEvent.keyDown(document.activeElement!, {key:'Escape'})
  await waitFor(() => expect(trigger).toHaveFocus())
})


it('shows the effective administrator identity alongside the label user name', async () => {
  vi.mocked(api.bootstrap).mockResolvedValue({ actor: { authUserId: 'label-admin', displayName: '管理员验收', isPlatformAdmin: true } })
  render(<App />)
  const menu = await screen.findByRole('button', { name: '用户菜单' })
  expect(menu).toHaveTextContent('管理员验收')
  expect(menu).toHaveAttribute('title', '管理员验收 · 系统管理员')
  fireEvent.click(menu)
  expect(screen.getByRole('menu', { name: '用户菜单' })).toHaveTextContent('系统管理员')
})

it('creates a new company in-place via FolioRecordEditorModal, refreshes catalog, and binds the field', async () => {
  const folioBootstrap = {
    masterDataMode: 'core-pg',
    actor: { authUserId: 'label-qa', displayName: 'QA', isPlatformAdmin: false, canEdit: true, permissionKeys: ['records.create', 'records.edit', 'contacts.view', 'contacts.create', 'contacts.edit'] },
    catalogs: [
      {
        key: 'entities',
        label: '主体',
        nameField: '全名',
        fields: [
          { name: '全名', type: 'text', required: true },
          { name: '简称', type: 'text' },
          { name: '角色', type: 'multiSelect', options: ['我方', '客户', '供应商'] },
          { name: '供应商细分', type: 'multiSelect', options: ['货品', '物流', '仓储'] },
          { name: '资料状态', type: 'select', options: ['正常', '归档'] },
        ],
      },
    ],
    records: [],
    sync: { configured: false, running: false, lastRun: null, counts: {}, conflicts: [] },
  }
  const createdRecord = {
    id: 'ent-new-1',
    kind: 'entities',
    code: 'ZT-001',
    fields: { 全名: '原位新建科技有限公司', 角色: ['我方'], 供应商细分: [], 资料状态: '正常' },
    version: 1,
    createdAt: '2026-11-25T10:00:00.000Z',
    updatedAt: '2026-11-25T10:00:00.000Z',
    syncStatus: 'synced',
    availability: 'available',
    readonlyFields: [],
  }

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === '/trada/passauth/api/auth/preferences/theme' && init?.method === 'GET') {
      return Response.json({ theme: 'turquoise', revision: 0 })
    }
    if (url === '/trada/folio/api/bootstrap') {
      return Response.json(folioBootstrap)
    }
    if (url === '/trada/folio/api/records/entities' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { fields: Record<string, unknown> }
      expect(body.fields['全名']).toBe('原位新建科技有限公司')
      expect(body.fields['角色']).toEqual(['我方'])
      return Response.json({ record: createdRecord }, { status: 201 })
    }
    throw new Error(`Unexpected Label test request: ${url}`)
  })

  vi.mocked(api.catalog)
    .mockResolvedValueOnce(emptyCatalog)
    .mockResolvedValueOnce({ entities: [{ id: 'ent-new-1', version: 1, code: 'ZT-001', name: '原位新建科技有限公司', usage: ['我方主体'] }], contacts: [] })

  await renderEditor()
  expect(screen.queryByRole('link', { name: '在 Folio 维护资料' })).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: '新建我方主体' }))
  const dialog = await screen.findByRole('dialog', { name: '新建主体' })
  expect(dialog.closest('.modal-panel')).toHaveClass('folio-editor--entity-create')

  fireEvent.change(within(dialog).getByLabelText(/全名/), { target: { value: '原位新建科技有限公司' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '保存资料' }))

  await waitFor(() => expect(screen.queryByRole('dialog', { name: '新建主体' })).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByRole('textbox', { name: '公司' })).toHaveValue('原位新建科技有限公司'))
  expect(screen.getByText(/Folio 资料编号：ZT-001/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '维护资料' })).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: '在 Folio 管理' })).not.toBeInTheDocument()
})

it('opens entity contacts in-place from a selected contact field and refreshes catalog on close', async () => {
  const folioBootstrap = {
    masterDataMode: 'core-pg',
    actor: { authUserId: 'label-qa', displayName: 'QA', isPlatformAdmin: false, canEdit: true, permissionKeys: ['records.create', 'records.edit', 'contacts.view', 'contacts.create', 'contacts.edit'] },
    catalogs: [
      {
        key: 'entities',
        label: '主体',
        nameField: '全名',
        fields: [
          { name: '全名', type: 'text', required: true },
          { name: '资料状态', type: 'select', options: ['正常', '归档'] },
        ],
      },
    ],
    records: [
      {
        id: 'ent-1',
        kind: 'entities',
        code: 'ZT-009',
        fields: { 全名: '既有主体公司', 资料状态: '正常' },
        version: 2,
        createdAt: '2026-11-25T10:00:00.000Z',
        updatedAt: '2026-11-25T10:00:00.000Z',
        syncStatus: 'synced',
        availability: 'available',
        readonlyFields: [],
      },
    ],
    sync: { configured: false, running: false, lastRun: null, counts: {}, conflicts: [] },
  }

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === '/trada/passauth/api/auth/preferences/theme' && init?.method === 'GET') {
      return Response.json({ theme: 'turquoise', revision: 0 })
    }
    if (url === '/trada/folio/api/bootstrap') {
      return Response.json(folioBootstrap)
    }
    if (url === '/trada/folio/api/contacts?entityId=ent-1') {
      return Response.json({
        contacts: [{ id: 'c-1', entityId: 'ent-1', name: '张三', phone: '13800000000', rolePhones: [{ role: '销售', phone: '13800000000' }], status: '正常', version: 1, createdAt: '2026-11-25T10:00:00.000Z', updatedAt: '2026-11-25T10:00:00.000Z' }],
      })
    }
    throw new Error(`Unexpected Label test request: ${url}`)
  })

  const template = makeTemplate()
  template.fields = template.fields.map((field) =>
    field.kind === 'contact'
      ? { ...field, value: '张三 13800000000', sourceId: 'c-1', sourceVersion: 1 }
      : field,
  )
  vi.mocked(api.catalog).mockResolvedValue({
    entities: [{ id: 'ent-1', version: 2, code: 'ZT-009', name: '既有主体公司', usage: ['我方主体'] }],
    contacts: [{ id: 'c-1', version: 1, name: '张三', phone: '13800000000', role: '销售', entityId: 'ent-1', entityVersion: 2 }],
  })

  await renderEditor(template)
  expect(api.catalog).toHaveBeenCalledTimes(1)

  fireEvent.click(screen.getByRole('button', { name: '维护联系人' }))
  const dialog = await screen.findByRole('dialog', { name: '编辑主体' })
  expect(within(dialog).getByRole('tab', { name: '联系人' })).toHaveAttribute('aria-selected', 'true')
  expect(await within(dialog).findByText('张三')).toBeInTheDocument()

  fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑主体' })).not.toBeInTheDocument())
  await waitFor(() => expect(api.catalog).toHaveBeenCalledTimes(2))
})

it('opens the session expired dialog when Folio returns 401 inside the embedded modal', async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === '/trada/passauth/api/auth/preferences/theme' && init?.method === 'GET') {
      return Response.json({ theme: 'turquoise', revision: 0 })
    }
    if (url === '/trada/folio/api/bootstrap') {
      return Response.json({ message: '请先登录' }, { status: 401 })
    }
    throw new Error(`Unexpected Label test request: ${url}`)
  })

  await renderEditor()
  fireEvent.click(screen.getByRole('button', { name: '新建主体' }))
  expect(await screen.findByRole('dialog', { name: '登录已过期' })).toBeInTheDocument()
})
