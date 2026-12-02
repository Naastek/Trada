import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { StrictMode } from 'react'
import { clearAllSwrCaches } from '../../../integrations/folioCatalog/sessionDataCache'
import App from './App'

const catalog = { key: 'groups', label: '往来集团', nameField: '集团名称', fields: [{ name: '集团名称', type: 'text', required: true }, { name: '角色', type: 'multiSelect', options: ['客户', '供应商'] }, { name: '资料状态', type: 'select', options: ['正常', '归档'] }, { name: '营业执照', type: 'attachment' }] } as const
const record = { id: 'group-1', kind: 'groups', code: 'GRP-001', fields: { '集团名称': '华东集团', '资料状态': '正常', '营业执照': [] }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
const boot = { actor: { authUserId: 'u1', displayName: '管理员', isPlatformAdmin: true, canEdit: true }, catalogs: [catalog, { key: 'entities', label: '主体', nameField: '全名', fields: [{ name: '全名', type: 'text' }, { name: '简称', type: 'text' }, { name: '所属集团', type: 'link', target: 'groups', single: true }, { name: '税号', type: 'text' }] }, { key: 'products', label: '产品', nameField: '产品名称', fields: [] }, { key: 'skus', label: '产品规格', nameField: '规格名称', fields: [] }, { key: 'locations', label: '仓库资料', nameField: '仓库名称', fields: [{ name: '仓库名称', type: 'text' }, { name: '所属集团', type: 'link', target: 'groups', single: true }, { name: '所在地区', type: 'text' }, { name: '详细地址', type: 'text' }, { name: '联系人', type: 'text' }, { name: '联系电话', type: 'text' }, { name: '资料状态', type: 'select', options: ['正常', '归档'] }] }], records: [record], sync: { configured: true, running: false, lastRun: null, counts: { pending: 0, synced: 1, conflict: 0, error: 0, missing: 0, uncertain: 0 }, conflicts: [] } }
function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) }
function renderFolio(strict = false) {
  const businessFetch = vi.mocked(fetch).getMockImplementation()
  if (!businessFetch) throw new Error('Folio business fetch fixture is required')
  vi.mocked(fetch).mockImplementation((input, init) => {
    if (String(input) === `${TRADA_API_BASE_PATHS.passauth}/auth/preferences/theme` && (init?.method ?? 'GET') === 'GET') {
      return Promise.resolve(json({ theme: 'turquoise', revision: 0 }))
    }
    return businessFetch(input, init)
  })
  const app = <ToastProvider eventName="folio:toast"><App /></ToastProvider>
  return render(strict ? <StrictMode>{app}</StrictMode> : app)
}

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  clearAllSwrCaches()
})

describe('Folio runtime', () => {
  beforeEach(() => { clearAllSwrCaches(); window.history.replaceState(null, '', '/trada/folio/?view=groups'); vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(boot) : json({ record })) ) })
  it.each([true, false])('opens linked group details with canEdit=%s', async canEdit => {
    window.history.replaceState(null, '', '/trada/folio/?view=entities&q=示例主体')
    const entity = { ...record, id: 'entity-1', code: 'ENT-001', kind: 'entities',
      fields: { 全名: '示例主体', 所属集团: [record.id, 'missing-group'] } }
    vi.mocked(fetch).mockImplementation(async url => String(url).includes('/bootstrap')
      ? json({ ...boot, actor: { ...boot.actor, canEdit, isPlatformAdmin: canEdit }, records: [record, entity] })
      : json({ record }))
    renderFolio()
    const cell = (await screen.findByRole('button', { name: '查看关联资料 · 华东集团 · GRP-001' })).closest('td')!
    expect(within(cell).getByText('关联资料已失效')).toBeInTheDocument()
    const edit = within(cell).queryByRole('button', { name: '编辑所属集团 · ENT-001' })
    if (canEdit) {
      fireEvent.click(edit!)
      expect(screen.getByRole('combobox', { name: '所属集团' })).toBeInTheDocument()
      expect(within(cell).queryByRole('button', { name: '查看关联资料 · 华东集团 · GRP-001' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '取消' }))
    } else {
      expect(edit).toBeNull()
    }
    fireEvent.click(within(cell).getByRole('button', { name: '查看关联资料 · 华东集团 · GRP-001' }))
    const detail = await screen.findByRole('dialog', { name: /往来集团/ })
    expect(within(detail).getByText('GRP-001')).toBeInTheDocument()
    expect(window.location.search).toBe('?view=groups&record=group-1')
    window.history.back()
    await waitFor(() => expect(window.location.search).toContain('view=entities'))
    expect(await screen.findByRole('button', { name: '查看关联资料 · 华东集团 · GRP-001' })).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get('q')).toBe('示例主体')
  })

  it('filters warehouses by their direct group link and restores the group from the URL', async () => {
    const west = { ...record, id: 'group-2', fields: { ...record.fields, 集团名称: '华西集团' } }
    const empty = { ...record, id: 'group-3', fields: { ...record.fields, 集团名称: '空白集团' } }
    const warehouse = (id: string, name: string, group?: string) => ({
      ...record, id, kind: 'locations',
      fields: { 仓库名称: name, ...(group ? { 所属集团: [group] } : {}) },
    })
    const entity = { ...record, id: 'entity-1', kind: 'entities', fields: { 全名: '华东集团下属主体', 所属集团: [record.id] } }
    const records = [record, west, empty, entity, warehouse('east', '东区仓库', record.id), warehouse('west', '西区仓库', west.id), warehouse('old', '旧仓库')]
    window.history.replaceState(null, '', '/trada/folio/?view=locations&group=group-1')
    vi.mocked(fetch).mockImplementation(async url => String(url).endsWith('/bootstrap') ? json({ ...boot, records }) : json({}))
    renderFolio()

    const groupFilter = await screen.findByRole('combobox', { name: '按集团筛选地点' })
    expect(groupFilter).toHaveTextContent('华东集团')
    expect(await screen.findByText('东区仓库')).toBeInTheDocument()
    expect(screen.queryByText('西区仓库')).not.toBeInTheDocument()
    expect(screen.queryByText('旧仓库')).not.toBeInTheDocument()

    const selectGroup = async (label: string) => {
      fireEvent.click(screen.getByRole('combobox', { name: '按集团筛选地点' }))
      const menu = await screen.findByRole('group', { name: '地点集团选项' })
      fireEvent.click(within(menu).getByRole(label === '全部地点' ? 'button' : 'option', { name: label }))
    }

    await selectGroup('华西集团')
    expect(await screen.findByText('西区仓库')).toBeInTheDocument()
    expect(screen.queryByText('东区仓库')).not.toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get('group')).toBe(west.id)

    await selectGroup('空白集团')
    await waitFor(() => expect(screen.getByRole('combobox', { name: '按集团筛选地点' })).toHaveTextContent('空白集团'))
    expect(screen.queryByText('西区仓库')).not.toBeInTheDocument()

    act(() => window.history.back())
    await waitFor(() => expect(screen.getByRole('combobox', { name: '按集团筛选地点' })).toHaveTextContent('华西集团'))
    expect(screen.getByText('西区仓库')).toBeInTheDocument()

    await selectGroup('全部地点')
    expect(await screen.findByText('旧仓库')).toBeInTheDocument()
    expect(screen.getByText('东区仓库')).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).has('group')).toBe(false)
  })

  it('restores scoped location filters, numeric sort and the same-name record opened by keyboard', async () => {
    const location = (id: string, code: string, name: string, groups: string[] = [record.id]) => ({
      ...record, id, code, kind: 'locations', fields: { 仓库名称: name, 所属集团: groups, 资料状态: '正常' },
    })
    const second = location('loc-two', 'FL-2', '南库')
    const locations = [
      location('loc-ten', 'FL-10', '南库'), second, location('loc-north', 'FL-3', '北库'),
      { ...location('loc-archived', 'FL-1', '南库'), availability: 'archived' },
      location('loc-other', 'FL-4', '南库', []),
    ]
    window.history.replaceState(null, '', '/trada/folio/?view=locations&group=group-1')
    vi.mocked(fetch).mockImplementation(async url => String(url).endsWith('/bootstrap')
      ? json({ ...boot, records: [record, ...locations] })
      : json({ record: second }))
    const first = renderFolio()
    const codes = () => within(screen.getByRole('table')).getAllByRole('row').slice(1)
      .map(row => within(row).getAllByRole('cell')[0].textContent)
    fireEvent.change(await screen.findByRole('searchbox', { name: '搜索地点' }), { target: { value: '南库' } })
    expect(screen.getByRole('button', { name: '筛选资料状态' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^编号，/ }))
    expect(codes()).toEqual(['FL-2', 'FL-10'])
    fireEvent.click(screen.getByRole('button', { name: /编号，当前升序/ }))
    expect(codes()).toEqual(['FL-10', 'FL-2'])
    expect(screen.getByText('当前 2 条')).toBeInTheDocument()

    const listUrl = window.location.href
    const target = screen.getByRole('row', { name: /FL-2/ })
    fireEvent.click(within(target).getByRole('button', { name: '查看资料 · FL-2' }))
    await screen.findByRole('dialog', { name: '编辑地点' })
    expect(new URLSearchParams(window.location.search).get('record')).toBe(second.id)
    first.unmount()
    renderFolio()
    await screen.findByRole('dialog', { name: '编辑地点' })
    act(() => window.history.back())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(window.location.href).toBe(listUrl)
    expect(codes()).toEqual(['FL-10', 'FL-2'])
    expect(screen.getByRole('searchbox', { name: '搜索地点' })).toHaveValue('南库')
    expect(screen.getByRole('button', { name: '筛选资料状态' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /编号/ })).toHaveAttribute('aria-sort', 'descending')

    fireEvent.click(screen.getByRole('button', { name: '筛选资料状态' }))
    fireEvent.click(await screen.findByRole('option', { name: '归档' }))
    expect(codes()).toEqual(['FL-1'])
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索地点' }), { target: { value: '不存在' } })
    expect(screen.getByText('没有匹配的资料')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(codes()).toEqual(['FL-10', 'FL-4', 'FL-3', 'FL-2'])
    expect(new URLSearchParams(window.location.search).has('group')).toBe(false)
  })

  it('fills the original missing number while preserving an unsaved draft and uses the new version on save', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&record=group-1')
    const missing = { ...record, code: null }
    const numbered = { ...missing, code: 'FOL-G-000009', version: 2 }
    const updates: Array<Record<string, unknown>> = []
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/bootstrap')) return json({ ...boot, masterDataMode: 'primary', records: [missing] })
      if (String(url).endsWith('/assign-code')) return json({ record: numbered })
      if (init?.method === 'PUT') { const body = JSON.parse(String(init.body)); updates.push(body); return json({ record: { ...numbered, fields: body.fields, version: 3 } }) }
      if (String(url).endsWith('/sync')) return json(boot.sync)
      return json({ record: numbered })
    })
    renderFolio()
    const editor = await screen.findByRole('dialog', { name: '编辑往来集团' })
    fireEvent.change(within(editor).getByRole('textbox', { name: '集团名称' }), { target: { value: '未保存的草稿' } })
    fireEvent.click(within(editor).getByRole('button', { name: '补齐资料编号' }))
    await within(editor).findByText('FOL-G-000009')
    expect(within(editor).getByRole('textbox', { name: '集团名称' })).toHaveValue('未保存的草稿')
    expect(within(editor).queryByRole('button', { name: '补齐资料编号' })).not.toBeInTheDocument()
    fireEvent.click(within(editor).getByRole('button', { name: '保存资料' }))
    await waitFor(() => expect(updates).toEqual([expect.objectContaining({ version: 2, fields: expect.objectContaining({ 集团名称: '未保存的草稿' }) })]))
  })
  it('uses one group directory and saves customer and supplier as simultaneous tags', async () => {
    const tagged = { ...record, fields: { ...record.fields, 角色: ['客户', '供应商'] } }
    let saved: Record<string, unknown> | undefined
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).includes('/bootstrap')) return json({ ...boot, masterDataMode: 'primary', records: [tagged] })
      if (init?.method === 'PUT') { saved = JSON.parse(String(init.body)).fields; return json({ record: { ...tagged, fields: saved, version: 2 } }) }
      return json({ record: tagged })
    })
    renderFolio()
    const row = (await screen.findByText('华东集团')).closest('tr')!
    expect(within(row).getByText('客户')).toHaveClass('split-detail-chip')
    expect(within(row).getByText('供应商')).toHaveClass('split-detail-chip')
    expect(screen.getByRole('button', { name: '新建往来集团' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /新增客户|新增供应商/ })).not.toBeInTheDocument()
    fireEvent.click(within(row).getByRole('button', { name: /^编辑集团名称 · / }))
    const dialog = await screen.findByRole('row', { name: '往来集团行编辑' })
    expect(within(dialog).queryByRole('combobox', { name: '选择角色' })).not.toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText('集团名称'), { target: { value: '切换格后保留' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /^编辑角色 · / }))
    expect(within(dialog).queryByRole('textbox', { name: '集团名称' })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: '选择角色' })).toHaveTextContent('已选 2 项')
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(saved).toMatchObject({ 集团名称: '切换格后保留', 角色: ['客户', '供应商'] }))
  })
  it('discards a late conflict lookup after switching from record A to record B', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&record=group-1')
    const other = { ...record, id: 'group-2', fields: { ...record.fields, 集团名称: '另一客户' } }
    let resolveLookup!: (response: Response) => void
    const lookup = new Promise<Response>(resolve => { resolveLookup = resolve })
    const writes: string[] = []
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const path = String(url)
      if (path.endsWith('/bootstrap')) return json({ ...boot, records: [record, other] })
      if (path.endsWith('/records/groups/group-1') && init?.method === 'PUT') { writes.push('A'); return json({ message: '资料已更新' }, 409) }
      if (path.endsWith('/records/groups/group-1')) return lookup
      if (path.endsWith('/records/groups/group-2') && init?.method === 'PUT') { writes.push('B'); return json({ record: { ...other, fields: JSON.parse(String(init.body)).fields, version: 2 } }) }
      return json({ record })
    })
    renderFolio()
    const editor = await screen.findByRole('dialog', { name: '编辑往来集团' })
    fireEvent.change(within(editor).getByRole('textbox', { name: '集团名称' }), { target: { value: 'A的输入' } })
    fireEvent.click(within(editor).getByRole('button', { name: '保存资料' }))
    await within(editor).findByText('资料已更新')
    fireEvent.click(within(editor).getByRole('button', { name: '取消' }))
    fireEvent.click(await screen.findByRole('button', { name: /^放弃修改$/ }))
    await waitFor(() => expect(editor).not.toBeInTheDocument())
    const row = screen.getByText('另一客户').closest('tr')!
    fireEvent.click(within(row).getByRole('button', { name: /^查看资料 · / }))
    await screen.findByRole('dialog', { name: '编辑往来集团' })
    await act(async () => { resolveLookup(json({ record: { ...record, version: 2, fields: { ...record.fields, 集团名称: 'A的新版本' } } })); await lookup })
    expect(screen.queryByRole('button', { name: '以最新版本为基础保存当前填写' })).not.toBeInTheDocument()
    const next = screen.getByRole('dialog', { name: '编辑往来集团' })
    fireEvent.change(within(next).getByRole('textbox', { name: '集团名称' }), { target: { value: 'B的输入' } })
    fireEvent.click(within(next).getByRole('button', { name: '保存资料' }))
    await waitFor(() => expect(writes).toEqual(['A', 'B']))
  })
  it('clears a failed save after retry succeeds without losing the draft', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&record=group-1')
    const read = vi.mocked(fetch).getMockImplementation()!
    const writes: unknown[] = []
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/records/groups/group-1') && init?.method === 'PUT') {
        const payload = JSON.parse(String(init.body))
        writes.push(payload)
        return writes.length === 1 ? json({ message: '暂时失败' }, 503) : json({ record: { ...record, fields: payload.fields, version: 2 } })
      }
      return read(url, init)
    })
    renderFolio()
    const dialog = await screen.findByRole('dialog', { name: '编辑往来集团' })
    const name = within(dialog).getByRole('textbox', { name: /^集团名称$/ })
    fireEvent.change(name, { target: { value: '重试后的集团' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /^保存资料$/ }))
    expect(await within(dialog).findByText('保存失败，请检查输入后重试。')).toBeInTheDocument()
    expect(name).toHaveValue('重试后的集团')
    fireEvent.click(within(dialog).getByRole('button', { name: /^保存资料$/ }))
    await waitFor(() => expect(within(dialog).queryByText('保存失败，请检查输入后重试。')).not.toBeInTheDocument())
    await waitFor(() => expect(writes).toHaveLength(2))
    expect(name).toHaveValue('重试后的集团')
  })
  it('renders catalog metadata and restores a selected record from the URL', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&record=group-1&source=stoka#detail')
    renderFolio()
    expect(await screen.findByRole('button', { name: '往来集团' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('button', { name: '主体' })).toBeInTheDocument()
    expect(await screen.findByRole('dialog', { name: '编辑往来集团' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '集团主体关系' })).not.toBeInTheDocument()
    expect(window.location.search).toContain('record=group-1')
    expect(screen.getByText('已同步')).toBeInTheDocument()
    expect(screen.queryByText('synced')).not.toBeInTheDocument()
  })
  it('renders semantic SVG icons for every catalog in the shared sidebar navigation', async () => {
    renderFolio()
    const navigation = await screen.findByRole('navigation', { name: '资料类别' })
    const iconClasses: string[] = []
    const displayLabels = boot.catalogs.map(item => item.key === 'locations' ? '地点' : item.label)
    for (const label of displayLabels) {
      const button = navigation.querySelector(`button[title="${label}"]`)
      expect(button).toHaveClass('nav-item')
      expect(button).toHaveAttribute('title', label)
      expect(button?.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
      expect(button?.querySelector('.nav-item__label')).toHaveTextContent(label)
      iconClasses.push(button?.querySelector('svg')?.getAttribute('class') ?? '')
    }
    expect(new Set(iconClasses).size).toBe(boot.catalogs.length)
    expect(navigation.querySelector('[aria-current="page"]')).toHaveClass('nav-item--active')
    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const mobileNavigation = screen.getByRole('navigation', { name: '手机导航' }).querySelector('.folio-nav')
    for (const label of displayLabels) {
      const button = mobileNavigation?.querySelector(`button[title="${label}"]`)
      expect(button).toHaveClass('mobile-menu__item')
      expect(button?.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    }
    expect(mobileNavigation?.querySelector('[aria-current="page"]')).toHaveClass('mobile-menu__item--active')
  })
  it('marks the current mobile software and preserves the workspace URL when it is clicked', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=entities&source=stoka#list')
    renderFolio()
    await screen.findByRole('navigation', { name: '资料类别' })
    fireEvent.click(screen.getByRole('button', { name: '打开所有应用' }))
    const switcher = screen.getAllByRole('navigation', { name: '所有应用' }).at(-1)!
    const current = within(switcher).getByRole('link', { name: /^Folio/ })
    expect(switcher.querySelectorAll('a[aria-current="page"]')).toHaveLength(1)
    expect(current).toHaveAttribute('aria-current', 'page')
    expect(current).toHaveClass('mobile-menu__item--active')
    expect(within(switcher).getByRole('link', { name: /^Stoka/ })).not.toHaveAttribute('aria-current')
    const before = window.location.href
    expect(fireEvent.click(current)).toBe(false)
    expect(window.location.href).toBe(before)
  })
  it('keeps a Folio contact deep link and shows its linked entity and version history', async () => {
    const entity = { ...record, id: 'entity-1', kind: 'entities', availability: 'available', fields: { 全名: '主体甲', 资料状态: '正常' } }
    const contact = { id: 'contact-1', entityId: 'entity-1', name: '张三', phone: '13800000000', status: '正常', version: 1, createdAt: '2026-09-23T00:00:00Z', updatedAt: '2026-09-23T00:00:00Z' }
    window.history.replaceState(null, '', '/trada/folio/?view=contacts&record=contact-1#detail')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json({ ...boot, records: [record, entity] }) : String(url).includes('/contacts') && !String(url).endsWith('/revisions') ? json({ contacts: [contact] }) : json({ revisions: [{ contact, actorAuthUserId: 'u1', actorDisplayName: '管理员', recordedAt: '2026-09-23T00:00:00Z' }, { contact: { ...contact, version: 0 }, actorAuthUserId: 'internal-only-id', actorDisplayName: null, recordedAt: '2026-09-22T00:00:00Z' }] }))
    renderFolio()
    expect(await screen.findByRole('heading', { name: '张三' })).toBeInTheDocument()
    expect(window.location.search).toContain('view=entities&record=entity-1')
    fireEvent.click(within(screen.getByRole('region', { name: '联系人' })).getByRole('button', { name: '资料版本' }))
    expect(await screen.findByText(/版本 1，张三，13800000000，正常/)).toBeInTheDocument()
    expect(screen.getByText(/未记录操作人/)).toBeInTheDocument()
    expect(screen.queryByText(/internal-only-id/)).not.toBeInTheDocument()

  })
  it('keeps contact creation inside the contact workspace and opens contact details from the contact row', async () => {
    const entity = { ...record, id: 'entity-1', kind: 'entities', availability: 'available', fields: { 全名: '主体甲', 资料状态: '正常' } }
    const contact = { id: 'contact-1', entityId: 'entity-1', name: '张三', phone: '13800000000', status: '正常', version: 1, createdAt: '', updatedAt: '' }
    window.history.replaceState(null, '', '/trada/folio/?view=entities&record=entity-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json({ ...boot, records: [record, entity] }) : String(url).includes('/contacts') && !String(url).endsWith('/revisions') ? json({ contacts: [contact] }) : json({ revisions: [] }))
    renderFolio()
    fireEvent.click(await screen.findByRole('tab', { name: '联系人' }))
    expect(await screen.findByText('张三')).toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: '资料类别' })).queryByRole('button', { name: '联系人' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '新建联系人' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: '新建undefined' })).not.toBeInTheDocument()
    fireEvent.keyDown(screen.getByText('张三').closest('tr')!, { key: 'Enter' })
    expect(await screen.findByRole('heading', { name: '张三' })).toBeInTheDocument()
  })
  it('asks before leaving an unsaved contact edit from the sidebar', async () => {
    const entity = { ...record, id: 'entity-1', kind: 'entities', availability: 'available', fields: { 全名: '主体甲', 资料状态: '正常' } }
    const contact = { id: 'contact-1', entityId: 'entity-1', name: '张三', phone: '13800000000', status: '正常', version: 1, createdAt: '', updatedAt: '' }
    window.history.replaceState(null, '', '/trada/folio/?view=contacts&record=contact-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json({ ...boot, records: [record, entity] }) : String(url).includes('/contacts') && !String(url).endsWith('/revisions') ? json({ contacts: [contact] }) : json({ revisions: [] }))
    renderFolio()
    await screen.findByRole('heading', { name: '张三' })
    fireEvent.change(screen.getByLabelText('姓名'), { target: { value: '李四' } })
    fireEvent.click(screen.getByRole('button', { name: '往来集团' }))
    expect(await screen.findByRole('dialog', { name: '放弃未保存修改' })).toBeInTheDocument()
  })
  it('requires an explicit impact confirmation before deactivating a contact', async () => {
    const entity = { ...record, id: 'entity-1', kind: 'entities', availability: 'available', fields: { 全名: '主体甲', 资料状态: '正常' } }
    const contact = { id: 'contact-1', entityId: 'entity-1', name: '张三', phone: '13800000000', status: '正常', version: 1, createdAt: '', updatedAt: '' }
    window.history.replaceState(null, '', '/trada/folio/?view=contacts&record=contact-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => String(url).includes('/bootstrap') ? json({ ...boot, records: [record, entity] }) : String(url).includes('/contacts') && (init?.method ?? 'GET') === 'GET' && !String(url).endsWith('/revisions') ? json({ contacts: [contact] }) : init?.method === 'PUT' ? json({ contact: { ...contact, status: '归档', version: 2 } }) : json({ revisions: [] }))
    renderFolio()
    await screen.findByRole('heading', { name: '张三' })
    fireEvent.click(within(screen.getByRole('region', { name: '联系人' })).getByRole('combobox', { name: '选择资料状态' }))
    fireEvent.click(await screen.findByRole('option', { name: '归档' }))
    fireEvent.click(screen.getByRole('button', { name: '保存联系人' }))
    expect(await screen.findByRole('dialog', { name: '确认归档联系人' })).toHaveTextContent('将不再供 Label 选择')
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith('/contacts/contact-1') && init?.method === 'PUT')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '确认归档' }))
    await waitFor(() => {
      const call = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith('/contacts/contact-1') && init?.method === 'PUT')
      expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ status: '归档', version: 1, confirmDeactivate: true })
    })
  })
  it('reports saved center data and incomplete failed application sync separately in legacy mode', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&record=group-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => String(url).includes('/bootstrap') ? json(boot) : init?.method === 'PUT' ? json({ record: { ...record, version: 2, fields: { ...record.fields, 集团名称: '已保存集团' } }, projection: { status: 'failed', errors: 1, conflicts: 0 } }) : json({ record }))
    renderFolio()
    await screen.findByRole('dialog', { name: '编辑往来集团' })
    fireEvent.change(screen.getByLabelText('集团名称'), { target: { value: '已保存集团' } })
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }))
    expect(await screen.findByText('资料已保存，应用同步未完成，请查看同步状态。')).toBeInTheDocument()
    expect(screen.getByLabelText('集团名称')).toHaveValue('已保存集团')
  })
  it('shows normal saved toast without sync error when projection is unconfigured or in core-pg mode', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&record=group-1')
    const coreBoot = { ...boot, masterDataMode: 'core-pg' as const }
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('/bootstrap')) return json(coreBoot)
      if (init?.method === 'PUT') return json({ record: { ...record, version: 2, fields: { ...record.fields, 集团名称: '已保存集团' } }, projection: { status: 'unconfigured', errors: 0, conflicts: 0 } })
      if (init?.method === 'POST') return json({ record: { ...record, id: 'group-2', code: 'FG-000002', version: 1, fields: { 集团名称: '新建集团', 资料状态: '正常' } } }, 201)
      return json({ record })
    })
    renderFolio()
    await screen.findByRole('dialog', { name: '编辑往来集团' })
    fireEvent.change(screen.getByLabelText('集团名称'), { target: { value: '已保存集团' } })
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }))
    expect(await screen.findByText('资料已保存')).toBeInTheDocument()
    expect(screen.queryByText('资料已保存，应用同步未完成，请查看同步状态。')).not.toBeInTheDocument()
    expect(screen.getByLabelText('集团名称')).toHaveValue('已保存集团')
  })
  it('shows normal saved toast when creating a record in core-pg mode', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups')
    const coreBoot = { ...boot, masterDataMode: 'core-pg' as const }
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('/bootstrap')) return json(coreBoot)
      if (init?.method === 'POST') return json({ record: { ...record, id: 'group-2', code: 'FG-000002', version: 1, fields: { 集团名称: '新建集团', 资料状态: '正常' } } }, 201)
      return json({ record })
    })
    renderFolio()
    await screen.findByText('华东集团')
    fireEvent.click(screen.getByRole('button', { name: '新建往来集团' }))
    const input = await screen.findByLabelText('集团名称')
    fireEvent.change(input, { target: { value: '新建集团' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText('资料已保存')).toBeInTheDocument()
    expect(screen.queryByText('资料已保存，应用同步未完成，请查看同步状态。')).not.toBeInTheDocument()
  })
  it('filters the current catalog by name, abbreviation, or code', async () => {
    const searchableBoot = { ...boot, records: [{ ...record, fields: { ...record.fields, '简称': '华东' } }] }
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(searchableBoot) : json({ record }))
    renderFolio(); await screen.findByText('华东集团')
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索往来集团' }), { target: { value: 'GRP-001' } })
    expect(screen.getByText('华东集团')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索往来集团' }), { target: { value: '不存在' } })
    expect(await screen.findByText('没有匹配的资料')).toBeInTheDocument()
  })
  it.each(['all', 'active'])('atomically clears query and %s state while preserving catalog URL context', async (status) => {
    window.history.replaceState(null, '', `/trada/folio/?view=groups&q=华东&status=${status}&source=stoka`)
    renderFolio()
    expect(await screen.findByRole('searchbox', { name: '搜索往来集团' })).toHaveValue('华东')
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(screen.getByRole('searchbox', { name: '搜索往来集团' })).toHaveValue('')
    const params = new URLSearchParams(window.location.search)
    expect(params.get('q')).toBeNull()
    expect(params.get('status')).toBeNull()
    expect(params.get('view')).toBe('groups')
    expect(params.get('source')).toBe('stoka')
    expect(screen.queryByRole('button', { name: '清除筛选' })).not.toBeInTheDocument()
  })
  it('validates metadata requirements and focuses the first invalid field without sending a write', async () => {
    const withNumber = { ...boot, catalogs: [{ ...catalog, fields: [...catalog.fields, { name: '数值样例', type: 'number', required: true }] }, ...boot.catalogs.slice(1)] }
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(withNumber) : json({ record }))
    renderFolio(); await screen.findByText('华东集团')
    fireEvent.click(await screen.findByRole('button', { name: /^查看资料 · / }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('集团名称'), { target: { value: '' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存资料' }))
    expect(await within(dialog).findByText('请填写集团名称。')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('集团名称')).toHaveFocus()
    expect(within(dialog).getByLabelText('数值样例')).toHaveAttribute('aria-invalid', 'true')
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => ['POST', 'PUT', 'PATCH'].includes(init?.method ?? 'GET'))).toBe(false)
  })
  it('keeps the mobile field draft available after a save fails and retries from the frozen actions', async () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: query === '(max-width: 1023px)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })))
    let offline = true
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/bootstrap')) return json(boot)
      if (init?.method === 'PUT') {
        if (offline) throw new TypeError('Network unavailable')
        return json({ record: { ...record, version: 2, fields: JSON.parse(String(init.body)).fields } })
      }
      return json({ record })
    })
    try {
      renderFolio()
      fireEvent.click(await screen.findByRole('button', { name: '编辑集团名称 · GRP-001' }))
      const editor = await screen.findByRole('region', { name: '编辑资料 · GRP-001' })
      const name = within(editor).getByRole('textbox', { name: '集团名称' })
      expect(name).toHaveFocus()
      expect(within(screen.getByRole('table')).queryByRole('textbox')).toBeNull()
      fireEvent.change(name, { target: { value: '华东新集团' } })

      fireEvent.click(within(screen.getByRole('row', { name: '往来集团行编辑' })).getByRole('button', { name: '保存' }))
      expect(await within(editor).findByRole('alert')).toHaveTextContent('无法确认保存结果')
      expect(name).toHaveValue('华东新集团')

      offline = false
      fireEvent.click(within(screen.getByRole('row', { name: '往来集团行编辑' })).getByRole('button', { name: '保存' }))
      await waitFor(() => expect(editor).not.toBeInTheDocument())
      expect(screen.getByText('华东新集团')).toBeInTheDocument()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps an edited row mounted when combined filters hide it, then groups the saved value', async () => {
    const tagged = { ...record, fields: { ...record.fields, 角色: ['客户', '供应商'] } }
    const other = { ...record, id: 'group-2', code: 'GRP-002', fields: { ...record.fields, 集团名称: '华西集团', 角色: ['供应商'] } }
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/bootstrap')) return json({ ...boot, records: [tagged, other] })
      if (init?.method === 'PUT') return json({ record: { ...tagged, version: 2, fields: JSON.parse(String(init.body)).fields } })
      return json({ record: tagged })
    })
    renderFolio()
    const group = await screen.findByRole('combobox', { name: '分组' })
    fireEvent.click(group)
    fireEvent.click(await screen.findByRole('option', { name: '按角色分组' }))
    expect(screen.getByText('供应商、客户 · 1 条')).toBeInTheDocument()
    const filter = screen.getByRole('button', { name: '筛选角色' })
    fireEvent.click(filter)
    fireEvent.click(await screen.findByRole('option', { name: '客户' }))
    expect(screen.queryByText('华西集团')).toBeNull()
    const row = screen.getByText('华东集团').closest('tr')!
    fireEvent.click(within(row).getByRole('button', { name: /^编辑集团名称 · / }))
    const editor = screen.getByRole('row', { name: '往来集团行编辑' })
    const name = within(editor).getByRole('textbox', { name: '集团名称' })
    fireEvent.change(name, { target: { value: '华东新集团' } })
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索往来集团' }), { target: { value: '华西' } })
    expect(screen.getByText('当前 0 条')).toBeInTheDocument()
    expect(screen.getByRole('row', { name: '往来集团行编辑' })).toBe(editor)
    expect(name).toHaveValue('华东新集团')
    fireEvent.click(within(editor).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(editor).not.toBeInTheDocument())
    expect(screen.getByText('没有匹配的资料')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(screen.getByText('华东新集团')).toBeInTheDocument()
    expect(screen.getByText('供应商 · 1 条')).toBeInTheDocument()
    fireEvent.click(group)
    fireEvent.click(await screen.findByRole('option', { name: '不分组' }))
    expect(screen.queryByText('供应商 · 1 条')).toBeNull()
  })

  it('displays the saved grouping on the first render of catalog records', async () => {
    let respond!: (response: Response) => void
    const grouping = new Promise<Response>(resolve => { respond = resolve })
    const taggedRecord = { ...record, fields: { ...record.fields, 角色: ['供应商'] } }
    vi.mocked(fetch).mockImplementation(async url => {
      if (String(url).endsWith('/bootstrap')) return json({ ...boot, records: [taggedRecord] })
      if (String(url).endsWith('/catalog-grouping/groups')) return grouping
      return json({})
    })
    renderFolio()
    const table = await screen.findByRole('table')
    expect(within(table).queryByText('华东集团')).toBeNull()

    await act(async () => respond(json({ field: '角色' })))
    const [, group, data] = within(table).getAllByRole('row')
    expect(group).toHaveTextContent('供应商 · 1 条')
    expect(data).toHaveTextContent('华东集团')
  })

  it('keeps a temporary grouping local and saves no grouping only on explicit request', async () => {
    const writes: string[] = []
    let field = '角色'
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/bootstrap')) return json(boot)
      if (String(url).endsWith('/catalog-grouping/groups')) {
        if (init?.method === 'PUT') {
          field = JSON.parse(String(init.body)).field as string
          writes.push(field)
        }
        return json({ field })
      }
      return json({})
    })
    const first = renderFolio()
    const group = await screen.findByRole('combobox', { name: '分组' })
    await waitFor(() => expect(group).toHaveTextContent('按角色分组'))
    fireEvent.click(group)
    fireEvent.click(await screen.findByRole('option', { name: '不分组' }))
    expect(group).toHaveTextContent('不分组')
    expect(writes).toEqual([])
    fireEvent.click(group)
    fireEvent.click(await screen.findByRole('option', { name: '保存为全员默认' }))
    await waitFor(() => expect(writes).toEqual(['']))
    first.unmount()
    renderFolio()
    expect(await screen.findByRole('combobox', { name: '分组' })).toHaveTextContent('不分组')
  })

  it.each([
    ['groups', '集团名称', '集团名称'],
    ['entities', '全名', '全名'],
    ['products', '产品名称', '产品名称'],
    ['locations', '仓库名称', '地点名称'],
  ])('switches rows in %s, restoring changed drafts and leaving untouched rows alone', async (kind, field, label) => {
    const current = boot.catalogs.find(item => item.key === kind)!
    const catalogs = boot.catalogs.map(item => item.key === kind && !item.fields.some(value => value.name === field)
      ? { ...current, fields: [{ name: field, type: 'text' }] } : item)
    const samples = [1, 2, 3].map(n => ({ ...record, id: String(n), kind, code: `QA-${n}`, fields: { [field]: `样例${n}`, 资料状态: '正常' } }))
    window.history.replaceState(null, '', '/trada/folio/?view=' + kind)
    vi.mocked(fetch).mockImplementation(async url => String(url).endsWith('/bootstrap')
      ? json({ ...boot, catalogs, records: samples }) : json({}))
    renderFolio()
    const cell = (n: number) => screen.getByRole('button', { name: `编辑${label} · QA-${n}` })
    fireEvent.click(await screen.findByRole('button', { name: `编辑${label} · QA-1` }))
    fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value: '第一行草稿' } })
    fireEvent.click(cell(2))
    expect(screen.getByRole('textbox', { name: label })).toHaveValue('样例2')
    fireEvent.click(cell(3))
    expect(screen.getAllByText('草稿')).toHaveLength(1)
    fireEvent.click(cell(1))
    expect(screen.getByRole('textbox', { name: label })).toHaveValue('第一行草稿')
    expect(screen.getByRole('textbox', { name: label })).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    fireEvent.click(await screen.findByRole('button', { name: '放弃修改' }))
    await waitFor(() => expect(cell(1)).toHaveTextContent('样例1'))
    expect(screen.queryByText('草稿')).not.toBeInTheDocument()
  })

  it('fills checked visible rows in displayed order and keeps the failed row draft after another row saves', async () => {
    const names = ['验收源', '验收成功', '验收失败', '筛选外', '验收只读', '验收未选']
    const samples = names.map((name, index) => ({
      ...record, id: String(index), code: `QA-${index}`,
      fields: { 集团名称: name, 资料状态: '正常', 角色: ['客户'] },
      readonlyFields: index === 4 ? ['资料状态'] : [],
    }))
    const writes: string[] = []
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const path = String(url)
      if (path.endsWith('/bootstrap')) return json({ ...boot, records: samples })
      if (path.endsWith('/impact')) return json({ references: [] })
      if (init?.method === 'PUT') {
        const id = path.split('/').at(-1)!
        writes.push(id)
        return id === '2' ? json({ message: '验收拒绝' }, 400)
          : json({ record: { ...samples[Number(id)], fields: JSON.parse(String(init.body)).fields, version: 2 } })
      }
      return json({})
    })
    renderFolio()
    const cell = (id: number) => screen.getByRole('button', { name: `编辑资料状态 · QA-${id}` })
    const row = (id: number) => within(screen.getByText(`QA-${id}`, { exact: true }).closest('tr')!)
    fireEvent.click(await screen.findByRole('button', { name: /^批量修改$/ }))
    for (const id of [1, 2, 3]) fireEvent.click(await screen.findByRole('checkbox', { name: `选择资料 · QA-${id}` }))
    expect(screen.queryByRole('checkbox', { name: '选择资料 · QA-4' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索往来集团' }), { target: { value: '验收' } })
    fireEvent.click(screen.getByRole('combobox', { name: '分组' }))
    fireEvent.click(await screen.findByRole('option', { name: '按角色分组' }))
    fireEvent.click(cell(0))
    const status = screen.getByRole('combobox', { name: '选择资料状态' })
    fireEvent.click(status)
    fireEvent.click(await screen.findByRole('option', { name: '归档' }))
    fireEvent.keyDown(status, { key: 'd', ctrlKey: true })
    expect(writes).toEqual([])
    for (const id of [1, 2]) expect(row(id).getByText('草稿')).toBeInTheDocument()
    expect(row(5).queryByText('草稿')).not.toBeInTheDocument()
    fireEvent.click(cell(1))
    expect(screen.getByRole('combobox', { name: '选择资料状态' })).toHaveTextContent('归档')
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.queryByRole('combobox', { name: '选择资料状态' })).not.toBeInTheDocument())
    fireEvent.click(cell(2))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText('验收拒绝')).toBeInTheDocument()
    fireEvent.click(cell(5))
    fireEvent.click(cell(2))
    expect(screen.getByRole('combobox', { name: '选择资料状态' })).toHaveTextContent('归档')
    expect(screen.getByText('验收拒绝')).toBeInTheDocument()
    expect(writes).toEqual(['1', '2'])
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(row(3).queryByText('草稿')).not.toBeInTheDocument()
  })

  it.each([1023, 1024])('fills selected row drafts with the editor shortcut at %i px', async width => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: query === '(max-width: 1023px)' && width === 1023,
      media: query, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(),
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    })))
    try {
      const target = { ...record, id: 'group-2', code: 'GRP-002', fields: { ...record.fields, 集团名称: '目标集团' } }
      vi.mocked(fetch).mockImplementation(async url => String(url).endsWith('/bootstrap')
        ? json({ ...boot, records: [record, target] }) : json({}))
      renderFolio()
      const batch = await screen.findByRole('button', { name: /^批量修改$/ })
      await screen.findByText('GRP-002')
      const checkbox = () => screen.queryByRole('checkbox', { name: '选择资料 · GRP-002' })
      expect(checkbox()).not.toBeInTheDocument()
      fireEvent.click(batch)
      fireEvent.click(checkbox()!)
      expect(checkbox()).toBeChecked()
      fireEvent.click(screen.getByRole('button', { name: '退出批量修改' }))
      expect(checkbox()).not.toBeInTheDocument()
      fireEvent.click(batch)
      expect(checkbox()).not.toBeChecked()
      fireEvent.click(checkbox()!)
      fireEvent.click(screen.getByRole('button', { name: '编辑资料状态 · GRP-001' }))
      const editor = screen.getByRole('combobox', { name: '选择资料状态' })
      expect(Boolean(editor.closest('.folio-mobile-editor'))).toBe(width === 1023)
      fireEvent.click(editor)
      fireEvent.click(await screen.findByRole('option', { name: '归档' }))
      fireEvent.keyDown(editor, { key: 'd', metaKey: true })
      expect(within(screen.getByText('GRP-002').closest('tr')!).getByText('草稿')).toBeInTheDocument()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('fills a visible range without checkboxes and cancels only the fill drafts', async () => {
    const samples = ['填充源', '隐藏', '填充只读', '填充同值', '填充终点'].map((name, index) => ({
      ...record, id: `range-${index}`, code: `RANGE-${index}`,
      fields: { ...record.fields, 集团名称: name, 资料状态: index === 0 || index === 3 ? '归档' : '正常' },
      readonlyFields: index === 2 ? ['资料状态'] : [],
    }))
    vi.mocked(fetch).mockImplementation(async url => String(url).endsWith('/bootstrap')
      ? json({ ...boot, records: samples }) : json({}))
    window.history.replaceState(null, '', '/trada/folio/?view=groups&status=all')
    renderFolio()
    const source = await screen.findByRole('button', { name: '编辑资料状态 · RANGE-0' })
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索往来集团' }), { target: { value: '填充' } })
    fireEvent.click(screen.getByRole('button', { name: '编辑集团名称 · RANGE-0' }))
    expect(screen.queryByRole('button', { name: '选取填充终点' })).not.toBeInTheDocument()
    fireEvent.click(source)
    const entry = screen.getByRole('button', { name: '向下填充范围' })
    const endpoint = screen.getByRole('button', { name: '编辑资料状态 · RANGE-4' })
    const sameValue = screen.getByRole('button', { name: '编辑资料状态 · RANGE-3' })
    fireEvent.click(entry)
    fireEvent.focus(endpoint)
    expect(endpoint.closest('td')).toHaveAttribute('data-fill-highlighted', 'true')
    expect(sameValue.closest('td')).toHaveAttribute('data-fill-highlighted', 'true')
    expect(screen.getByText('选中 2 条，1 条有变化，1 条值相同。')).toBeInTheDocument()
    fireEvent.keyDown(endpoint, { key: 'Escape' })
    expect(endpoint.closest('td')).not.toHaveAttribute('data-fill-highlighted')
    fireEvent.click(entry)
    fireEvent.click(endpoint)
    expect(endpoint.closest('td')).toHaveAttribute('data-fill-highlighted', 'true')
    expect(screen.getByText('填充草稿 1 条')).toBeInTheDocument()
    expect(within(screen.getByText('RANGE-4').closest('tr')!).getByText('草稿')).toBeInTheDocument()
    expect(within(screen.getByText('RANGE-3').closest('tr')!).queryByText('草稿')).not.toBeInTheDocument()
    expect(within(screen.getByText('RANGE-2').closest('tr')!).queryByText('草稿')).not.toBeInTheDocument()
    const requestRefresh = () => window.dispatchEvent(new Event('trada:before-page-refresh', { cancelable: true }))
    expect(requestRefresh()).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '取消填充' }))
    expect(requestRefresh()).toBe(true)
    expect(screen.queryByText('草稿')).not.toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
  })

  it.each([
    { name: '集团名称', value: '源集团', previous: '目标集团' },
    { name: '角色', value: ['客户', '供应商'], previous: ['客户'] },
    { name: '营业执照', value: [{ fileToken: 'file-1', name: 'license.pdf' }], previous: [] },
    { name: '营业执照', value: [], previous: [{ fileToken: 'file-2', name: 'old.pdf' }] },
    { name: '所属集团', value: ['parent'], previous: [] },
    { name: '每包装净含量', value: 2.5, previous: 12 },
  ])('saves the complete source value for $name ($value)', async ({ name, value, previous }) => {
    const fields = catalog.fields.some(field => field.name === name) ? catalog.fields : [
      ...catalog.fields, { name, type: name === '所属集团' ? 'link' : 'number', target: 'groups' },
    ]
    const source = { ...record, fields: { ...record.fields, [name]: value } }
    const target = { ...record, id: 'group-2', code: 'GRP-002', fields: { ...record.fields, [name]: previous } }
    const writes: unknown[] = []
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/bootstrap')) return json({ ...boot, catalogs: [{ ...catalog, fields }], records: [source, target] })
      if (init?.method === 'PUT') {
        writes.push(JSON.parse(String(init.body)).fields[name])
        return json({ record: { ...target, version: target.version + 1, fields: { ...target.fields, [name]: value } } })
      }
      return json({})
    })
    renderFolio()
    const label = name
    fireEvent.click(await screen.findByRole('button', { name: `编辑${label} · GRP-001` }))
    fireEvent.click(screen.getByRole('button', { name: '向下填充范围' }))
    fireEvent.click(screen.getByRole('button', { name: `编辑${label} · GRP-002` }))
    expect(writes).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: '保存填充' }))
    expect(await screen.findByText('已保存 1 条。')).toBeInTheDocument()
    expect(writes).toEqual([value])
  })

  it('batches only visible eligible rows and retries only failed saves', async () => {
    const samples = ['批量甲', '隐藏乙', '批量丙', '批量只读'].map((name, index) => ({
      ...record, id: `batch-${index}`, code: `GRP-${index + 1}`,
      fields: { ...record.fields, 集团名称: name },
      readonlyFields: index === 3 ? ['资料状态'] : [],
    }))
    const writes: string[] = []
    let failSecond = true
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const path = String(url)
      if (path.endsWith('/bootstrap')) return json({ ...boot, records: samples })
      if (path.endsWith('/impact')) return json({ references: [] })
      if (init?.method === 'PUT') {
        const id = path.split('/').at(-1)!
        writes.push(id)
        if (id === 'batch-2' && failSecond) return json({ message: '样例请求失败' }, 400)
        return json({ record: { ...samples.find(record => record.id === id)!, fields: JSON.parse(String(init.body)).fields, version: 2 } })
      }
      return json({})
    })
    renderFolio()
    fireEvent.click(await screen.findByRole('button', { name: /^批量修改$/ }))
    for (const index of [1, 2, 3]) fireEvent.click(await screen.findByRole('checkbox', { name: `选择资料 · GRP-${index}` }))
    expect(screen.queryByRole('checkbox', { name: '选择资料 · GRP-4' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索往来集团' }), { target: { value: '批量' } })
    fireEvent.click(screen.getByRole('button', { name: '修改已选行' }))
    fireEvent.click(screen.getByRole('combobox', { name: '批量修改字段' }))
    fireEvent.click(await screen.findByRole('option', { name: '资料状态' }))
    fireEvent.click(screen.getByRole('combobox', { name: '批量修改值' }))
    fireEvent.click(await screen.findByRole('option', { name: '归档' }))
    expect(screen.getByText('将修改 2 条。应用后生成草稿，保存后生效。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '应用到草稿' }))
    expect(screen.getAllByText('草稿')).toHaveLength(2)
    expect(writes).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: '保存草稿（2 条）' }))
    expect(await screen.findByText('已保存 1 条，1 条草稿待重试。')).toBeInTheDocument()
    expect(writes).toEqual(['batch-0', 'batch-2'])
    expect(screen.getByText('草稿待重试')).toBeInTheDocument()
    failSecond = false
    fireEvent.click(screen.getByRole('button', { name: '重试保存（1 条）' }))
    expect(await screen.findByText('已保存 1 条。')).toBeInTheDocument()
    expect(writes).toEqual(['batch-0', 'batch-2', 'batch-2'])
    expect(screen.queryByText('草稿待重试')).not.toBeInTheDocument()
  })

  it('creates a group at the top of the table even when the filter excludes it', async () => {
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => String(url).includes('/bootstrap') ? json(boot) : init?.method === 'POST' ? json({ record: { ...record, id: 'group-2', code: 'GRP-002', fields: { ...record.fields, '集团名称': '新集团' }, version: 1 } }) : json({ record }))
    renderFolio(); await screen.findByText('华东集团')
    fireEvent.click(screen.getByRole('combobox', { name: '分组' }))
    fireEvent.click(await screen.findByRole('option', { name: '按资料状态分组' }))
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索往来集团' }), { target: { value: '无匹配' } })
    const toolbar = screen.getByRole('group', { name: '筛选往来集团' })
    fireEvent.click(within(toolbar).getByRole('button', { name: '新建往来集团' }))
    const row = screen.getByRole('row', { name: '往来集团行编辑' })
    expect(row).toBe(screen.getByRole('table').querySelector('tbody > tr:first-child'))
    const name = within(row).getByLabelText('集团名称')
    expect(name).toHaveFocus()
    fireEvent.change(name, { target: { value: '新集团' } })
    fireEvent.click(within(row).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(row).not.toBeInTheDocument())
    expect(window.location.search).not.toContain('record=')
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(await screen.findByText('新集团')).toBeInTheDocument()
  })
  it('opens the requested Folio category create form and clears the one-time action from the URL', async () => {
    window.history.replaceState(null, '', '/trada/folio/?kind=products&action=create#new')
    const productCatalog = { key: 'products', label: '产品', nameField: '产品名称', fields: [{ name: '产品名称', type: 'text', required: true }] }
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json({ ...boot, catalogs: [...boot.catalogs.filter((item) => item.key !== 'products'), productCatalog] }) : json({ record }))
    renderFolio()
    expect(await screen.findByRole('dialog', { name: '新建产品' })).toBeInTheDocument()
    expect(window.location.search).toContain('view=products')
    expect(window.location.search).not.toContain('action=create')
    expect(window.location.hash).toBe('#new')
  })
  it('does not turn a Feishu-deleted product into an approval-style archive dialog', async () => {
    const product = { id: 'product-1', kind: 'products', code: 'PRD-001', fields: { 产品名称: '棕榈液油' }, version: 3, createdAt: '', updatedAt: '', syncStatus: 'missing', availability: 'available', readonlyFields: [] }
    const sku = { id: 'sku-1', kind: 'skus', code: 'SKU-001', fields: { 所属产品: ['product-1'], 规格名称: '1 kg/箱' }, version: 2, createdAt: '', updatedAt: '', syncStatus: 'error', availability: 'available', readonlyFields: [] }
    const missingBoot = { ...boot, records: [product, sku], sync: { ...boot.sync, lastRun: { status: 'failed', finishedAt: '', error: '产品规格：所属产品关联无效' }, counts: { ...boot.sync.counts, missing: 1, error: 1 }, missingRecords: [{ record: product, references: [{ id: sku.id, kind: sku.kind, code: sku.code, label: '1 kg/箱' }], sourceMappings: [{ sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: 'product-source-1' }] }] } }
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(missingBoot) : String(url).includes('/sync/run') ? json(missingBoot.sync) : json({ record }))
    renderFolio(); await screen.findByRole('button', { name: '同步' })
    fireEvent.click(screen.getByRole('button', { name: '同步' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '确认移出可用资料' })).not.toBeInTheDocument())
    expect(document.querySelector('.folio-sync-status')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '飞书资料同步失败' }))
    expect(screen.getByRole('tooltip')).toHaveTextContent(/来源缺失 1/)
  })
  it('shows a real version-conflict response and sends the current version', async () => {
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => String(url).includes('/bootstrap') ? json(boot) : init?.method === 'PUT' ? json({ message: 'conflict' }, 409) : json({ record }))
    renderFolio(); await screen.findByText('华东集团')
    fireEvent.click(screen.getByRole('button', { name: /^编辑集团名称 · / }))
    fireEvent.change(screen.getByLabelText('集团名称'), { target: { value: '已修改' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText('conflict')).toBeInTheDocument()
    expect(vi.mocked(fetch)).toHaveBeenCalledWith('/trada/folio/api/records/groups/group-1', expect.objectContaining({ method: 'PUT' }))
  })
  it('uses the shared file control and uploads selected attachments', async () => {
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(boot) : String(url).includes('/attachments') ? json({ attachment: { fileToken: 'file-1', name: 'license.pdf' } }) : json({ record }))
    renderFolio(); await screen.findByText('华东集团')
    fireEvent.click(screen.getByRole('button', { name: /^编辑营业执照 · / }))
    fireEvent.click(screen.getByRole('button', { name: '营业执照附件，0 个' }))
    const input = within(await screen.findByRole('dialog', { name: '营业执照' })).getByLabelText('营业执照')
    fireEvent.change(input, { target: { files: [new File(['ok'], 'license.pdf', { type: 'application/pdf' })] } })
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/trada/folio/api/attachments', expect.objectContaining({ method: 'POST' })))
  })
  it('defaults new records to the explicit usable status', async () => {
    renderFolio(); await screen.findByText('华东集团')
    fireEvent.click(screen.getByRole('button', { name: '新建往来集团' }))
    fireEvent.change(screen.getByLabelText('集团名称'), { target: { value: '空选项集团' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => {
      const request = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith('/records/groups') && init?.method === 'POST')
      expect(request).toBeTruthy()
      expect(JSON.parse(String(request?.[1]?.body)).fields['资料状态']).toBe('正常')
    })
  })
  it('redirects a legacy membership URL to the first active catalog and preserves unrelated state', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=memberships&source=stoka#detail')
    renderFolio()
    expect(await screen.findByRole('button', { name: '往来集团' })).toHaveAttribute('aria-current', 'page')
    expect(window.location.search).toBe('?view=groups&source=stoka')
    expect(window.location.hash).toBe('#detail')
  })
  it('allows an optional entity group link to be cleared and saves it as an empty link value', async () => {
    const entity = { id: 'entity-1', kind: 'entities', code: 'ENT-001', fields: { '全名': '华东贸易有限公司', '简称': null, '所属集团': ['group-1'], '税号': null }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    const entityBoot = { ...boot, records: [record, entity] }
    window.history.replaceState(null, '', '/trada/folio/?view=entities&record=entity-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => String(url).includes('/bootstrap') ? json(entityBoot) : init?.method === 'PUT' ? json({ record: { ...entity, fields: { ...entity.fields, '所属集团': [] } } }) : json({ record }))
    renderFolio()
    expect(await screen.findByRole('dialog', { name: '编辑主体' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: '选择所属集团' }))
    fireEvent.click(await screen.findByRole('button', { name: '不关联' }))
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }))
    await waitFor(() => {
      const request = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith('/records/entities/entity-1') && init?.method === 'PUT')
      expect(JSON.parse(String(request?.[1]?.body)).fields['所属集团']).toEqual([])
    })
  })
  it('keeps a stale linked record visible until the user clears it', async () => {
    const entity = { id: 'entity-1', kind: 'entities', code: 'ENT-001', fields: { '全名': '华东贸易有限公司', '简称': null, '所属集团': ['missing-group'], '税号': null }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    const entityBoot = { ...boot, records: [entity] }
    window.history.replaceState(null, '', '/trada/folio/?view=entities&record=entity-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(entityBoot) : json({ record: entity }))
    renderFolio()
    const editor = await screen.findByRole('dialog', { name: '编辑主体' })
    expect(within(editor).getByRole('combobox', { name: '选择所属集团' })).toHaveTextContent('关联资料已失效')
  })
  it.each([
    ['正常', '正常'],
    ['使用中', '正常'],
    [null, '正常'],
    ['归档', '归档'],
    ['停用', '归档'],
  ])('shows location status %s as %s in the list, row editor and detail', async (stored, label) => {
    const warehouse = { id: 'warehouse-1', kind: 'locations', code: 'FL-000011', fields: { '资料状态': stored, '仓库名称': '星双耀南沙仓', '所属集团': ['group-1'], '所在地区': '广州', '详细地址': '南沙区合成路 1 号', '联系人': '李测试', '联系电话': '13800000000' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    const warehouseBoot = { ...boot, records: [record, warehouse] }
    window.history.replaceState(null, '', '/trada/folio/?view=locations&status=all')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(warehouseBoot) : json({ record: warehouse }))
    renderFolio()
    expect(await screen.findByRole('button', { name: '地点' })).toHaveAttribute('aria-current', 'page')
    for (const label of ['编号', '地点名称', '所属集团', '详细地址', '资料状态', '保存与同步']) {
      expect(screen.getByRole('columnheader', { name: new RegExp(`^${label}`) })).toBeInTheDocument()
    }
    const row = within((await screen.findByText('FL-000011')).closest('tr')!)
    expect(row.getByText(label)).toBeInTheDocument()
    fireEvent.click(row.getByRole('button', { name: '编辑资料状态 · FL-000011' }))
    const inline = within(screen.getByRole('row', { name: '地点行编辑' }))
    const status = inline.getByRole('combobox', { name: '选择资料状态' })
    expect(status).toHaveTextContent(label)
    fireEvent.click(status)
    expect(await screen.findByRole('option', { name: '正常' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: '归档' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: label }))
    fireEvent.click(inline.getByRole('button', { name: '取消' }))
    const discard = screen.queryByRole('button', { name: '放弃修改' })
    if (discard) fireEvent.click(discard)
    await waitFor(() => expect(screen.queryByRole('row', { name: '地点行编辑' })).toBeNull())
    fireEvent.click(await screen.findByRole('button', { name: /^查看资料 · / }))
    const form = within(await screen.findByRole('dialog', { name: '编辑地点' }))
    expect(form.getByLabelText('地点名称')).toHaveValue(warehouse.fields.仓库名称)
    expect(within(form.getByRole('region', { name: '名称与归属' })).getByRole('combobox', { name: '选择资料状态' })).toHaveTextContent(label)
    expect(form.getByLabelText('联系人')).toHaveValue(warehouse.fields.联系人)
    expect(form.getByLabelText('联系电话')).toHaveValue(warehouse.fields.联系电话)
  })
  it('opens same-named locations by ID with edit-only permission and ignores a detail response after typing', async () => {
    window.history.replaceState(null, '', '/?view=locations')
    const fields = { 仓库名称: '同名地点', 详细地址: '原地址' }
    const first = { ...record, kind: 'locations', id: 'loc-a', code: 'FL-000001', fields }
    const second = { ...first, id: 'loc-b', code: 'FL-000002' }
    let firstReply!: (value: Response) => void
    const firstDetail = new Promise<Response>(resolve => { firstReply = resolve })
    let reply!: (value: Response) => void
    const delayed = new Promise<Response>(resolve => { reply = resolve })
    const fetcher = vi.mocked(fetch).mockImplementation(async url => {
      if (String(url).endsWith('/bootstrap')) return json({ ...boot, records: [first, second], actor: { ...boot.actor, permissionKeys: ['records.edit', 'records.view'] } })
      if (String(url).endsWith('/records/locations/loc-a')) return firstDetail
      if (String(url).endsWith('/records/locations/loc-b')) return delayed
      return json({})
    })
    renderFolio()
    const row = (await screen.findByText('FL-000002')).closest('tr')!
    expect(screen.queryByRole('button', { name: '新建地点' })).toBeNull()
    fireEvent.click(screen.getByText('FL-000001'))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }))
    fireEvent.click(within(row).getByRole('button', { name: /^查看资料 · / }))
    await act(async () => firstReply(json({ record: { ...first, fields: { ...fields, 详细地址: '另一地点' } } })))
    expect(within(screen.getByRole('dialog')).getByLabelText('详细地址')).toHaveValue('原地址')
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('/records/locations/loc-b'), expect.anything())
    const address = within(screen.getByRole('dialog')).getByLabelText('详细地址')
    fireEvent.change(address, { target: { value: '正在填写' } })
    await act(async () => reply(json({ record: { ...second, version: 2, fields: { ...fields, 详细地址: '并发修改' } } })))
    expect(address).toHaveValue('正在填写')
    expect(new URLSearchParams(window.location.search).get('record')).toBe(second.id)
  })

  it('opens and searches the group cell by code and writes only the chosen record ID', async () => {
    window.history.replaceState(null, '', '/?view=locations')
    const otherGroup = { ...record, id: 'group-2', code: 'GRP-002' }
    const fields = { 仓库名称: '同名地点', 所属集团: [record.id], 资料状态: '使用中' }
    const location = { ...record, id: 'location-1', code: 'FL-000011', kind: 'locations', fields }
    const otherLocation = { ...location, id: 'location-2', code: 'FL-000012' }
    const writes: Array<{ path: string; fields: Record<string, unknown> }> = []
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const path = String(url)
      if (path.endsWith('/bootstrap')) return json({ ...boot, records: [record, otherGroup, location, otherLocation] })
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))
        writes.push({ path, fields: body.fields })
        return json({ record: { ...location, version: 2, fields: body.fields } })
      }
      return json({})
    })
    renderFolio()
    fireEvent.click(await screen.findByRole('button', { name: '编辑所属集团 · FL-000011' }))
    const row = within(screen.getByRole('row', { name: '地点行编辑' }))
    const search = row.getByRole('combobox', { name: '所属集团' })
    expect(await screen.findByRole('option', { name: '华东集团 · GRP-001' })).toBeInTheDocument()
    fireEvent.change(search, { target: { value: 'GRP-002' } })
    expect(screen.queryByRole('option', { name: '华东集团 · GRP-001' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: '华东集团 · GRP-002' }))
    const filter = screen.getByRole('searchbox', { name: '搜索地点' })
    fireEvent.change(filter, { target: { value: '不匹配的筛选' } })
    expect(screen.getByText('当前筛选外的草稿已置顶保留')).toBeInTheDocument()
    expect(search).toHaveValue('华东集团 · GRP-002')
    fireEvent.change(filter, { target: { value: '' } })
    expect(screen.queryByText('当前筛选外的草稿已置顶保留')).not.toBeInTheDocument()
    expect(search).toHaveValue('华东集团 · GRP-002')
    fireEvent.click(row.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(writes).toEqual([{
      path: expect.stringContaining('/records/locations/location-1'),
      fields: expect.objectContaining({ 所属集团: [otherGroup.id], 资料状态: '正常' }),
    }]))
  })

  it('creates in the selected group, reads the native code after a matching receipt and preserves the draft version', async () => {
    window.history.replaceState(null, '', '/?view=locations&group=group-1')
    const saved = { ...record, id: 'loc-new', kind: 'locations', code: null, fields: { 仓库名称: '测试地点', 详细地址: '初稿', 所属集团: [record.id] } }
    let receiptVersion = 0
    let reads = 0
    let address = '初稿'
    const writes: Array<{ version?: number; fields: Record<string, unknown> }> = []
    const sync = () => ({ ...boot.sync, primary: { backupConfigured: true, deliveries: [{ recordId: saved.id, kind: saved.kind, target: 'backup', version: receiptVersion, state: 'succeeded' }] } })
    const latest = () => ({ ...saved, version: 2, code: 'FL-000123', fields: { ...saved.fields, 详细地址: address } })
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const path = String(url)
      if (path.endsWith('/bootstrap')) return json({ ...boot, records: receiptVersion ? [record, latest()] : [record], masterDataMode: 'primary', sync: sync() })
      if (path.endsWith('/sync')) return json(sync())
      if (path.endsWith('/records/locations') && init?.method === 'POST') {
        writes.push(JSON.parse(String(init.body)))
        return json({ record: saved }, 201)
      }
      if (path.endsWith('/records/locations/loc-new')) {
        if (init?.method === 'PUT') {
          const write = JSON.parse(String(init.body))
          writes.push(write)
          address = write.fields.详细地址
          return json({ record: latest() })
        }
        reads++
        return json({ record: latest() })
      }
      return json({})
    })
    const app = renderFolio()
    fireEvent.click(await screen.findByRole('button', { name: '新建地点' }))
    const creating = within(screen.getByRole('row', { name: '地点行编辑' }))
    expect(creating.getByRole('combobox', { name: '所属集团' })).toHaveValue('华东集团 · GRP-001')
    expect(creating.getByLabelText('地点名称')).toHaveFocus()
    fireEvent.change(creating.getByLabelText('地点名称'), { target: { value: saved.fields.仓库名称 } })
    fireEvent.click(creating.getByRole('button', { name: '保存' }))
    const savedRow = (await screen.findByText('测试地点')).closest('tr')!
    expect(within(savedRow).getByText('待编号')).toBeInTheDocument()
    expect(writes[0].fields).toMatchObject({ 仓库名称: '测试地点', 所属集团: [record.id] })
    fireEvent.click(within(savedRow).getByRole('button', { name: /^编辑地点名称 · / }))
    const editing = within(screen.getByRole('row', { name: '地点行编辑' }))
    expect(editing.getByLabelText('地点名称')).toHaveFocus()
    fireEvent.click(editing.getByRole('button', { name: /^编辑详细地址 · / }))
    fireEvent.change(editing.getByLabelText('详细地址'), { target: { value: '新地址' } })
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(reads).toBe(0)
    receiptVersion = saved.version
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(await editing.findByText('FL-000123')).toBeInTheDocument()
    expect(reads).toBe(1)
    expect(editing.getByLabelText('详细地址')).toHaveValue('新地址')
    fireEvent.click(editing.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(writes[1]).toMatchObject({ version: saved.version, fields: { 详细地址: '新地址' } }))
    expect(reads).toBe(1)
    app.unmount()
    renderFolio()
    fireEvent.click(await screen.findByRole('button', { name: /^查看资料 · / }))
    const reopened = within(await screen.findByRole('dialog', { name: '编辑地点' }))
    expect(reopened.getByLabelText('详细地址')).toHaveValue('新地址')
    expect(reopened.getByText('FL-000123')).toBeInTheDocument()
  })

  it('submits volume packaging facts without submitting the generated SKU name', async () => {
    const productCatalog = { key: 'products', label: '产品', nameField: '产品名称', fields: [{ name: '产品名称', type: 'text', required: true }] }
    const skuCatalog = { key: 'skus', label: '产品规格', nameField: '规格名称', fields: [{ name: '所属产品', type: 'link', target: 'products', single: true, required: true }, { name: '规格名称', type: 'text', required: true, derived: true }, { name: '每包装净含量', type: 'number', required: true }, { name: '计量单位', type: 'select', options: ['kg', 'g', 'MT', 'mL', 'L'], required: true }, { name: '包装单位', type: 'select', options: ['箱', '瓶'], required: true }, { name: '每包装净重', type: 'number' }, { name: '净重单位', type: 'select', options: ['g', 'kg', 'MT'] }, { name: '资料状态', type: 'select', options: ['正常', '归档'] }] }
    const product = { id: 'product-1', kind: 'products', code: 'PRD-001', fields: { '产品名称': '测试饮品' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    const skuBoot = { ...boot, catalogs: [...boot.catalogs.filter((item) => item.key !== 'products' && item.key !== 'skus'), productCatalog, skuCatalog], records: [product] }
    window.history.replaceState(null, '', '/trada/folio/?view=skus')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => String(url).includes('/bootstrap') ? json(skuBoot) : init?.method === 'POST' ? json({ record: { ...record, id: 'sku-1', kind: 'skus', fields: {} } }) : json({ record }))
    renderFolio(); await screen.findByRole('button', { name: '新建产品规格' })
    fireEvent.click(screen.getByRole('button', { name: '新建产品规格' }))
    expect(screen.queryByRole('textbox', { name: '规格名称' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: '选择所属产品' })); fireEvent.click(await screen.findByRole('option', { name: '测试饮品' }))
    fireEvent.change(screen.getByLabelText('每包装净含量'), { target: { value: '500' } })
    fireEvent.click(screen.getByRole('combobox', { name: '选择计量单位' })); fireEvent.click(await screen.findByRole('option', { name: 'mL' }))
    fireEvent.click(screen.getByRole('combobox', { name: '选择包装单位' })); fireEvent.click(await screen.findByRole('option', { name: '瓶' }))
    fireEvent.change(screen.getByLabelText('每包装净重'), { target: { value: '520' } })
    fireEvent.click(screen.getByRole('combobox', { name: '选择净重单位' })); fireEvent.click(await screen.findByRole('option', { name: 'g' }))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => {
      const request = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith('/records/skus') && init?.method === 'POST')
      const fields = JSON.parse(String(request?.[1]?.body)).fields
      expect(fields).toMatchObject({ '所属产品': ['product-1'], '每包装净含量': 500, '计量单位': 'mL', '包装单位': '瓶', '每包装净重': 520, '净重单位': 'g' })
      expect(fields).not.toHaveProperty('规格名称')
    })
  })
  it('keeps an invalid decimal in place and does not submit it', async () => {
    const skuCatalog = { key: 'skus', label: '产品规格', nameField: '规格名称', fields: [{ name: '规格名称', type: 'text', required: true }, { name: '包装内数量', type: 'number' }] }
    const sku = { id: 'sku-1', kind: 'skus', code: 'SKU-001', fields: { '规格名称': '500ml', '包装内数量': 12 }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    const skuBoot = { ...boot, catalogs: [...boot.catalogs.filter((item) => item.key !== 'skus'), skuCatalog], records: [sku] }
    window.history.replaceState(null, '', '/trada/folio/?view=skus&record=sku-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(skuBoot) : json({ record: sku }))
    renderFolio(); const editor = await screen.findByRole('dialog', { name: '编辑产品规格' })
    fireEvent.change(screen.getByLabelText('包装内数量'), { target: { value: '9..5' } })
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }))
    expect(await within(editor).findByRole('alert')).toHaveTextContent('请输入有效数字。')
    expect(screen.getByLabelText('包装内数量')).toHaveValue('9..5')
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
  })
  it('preserves an equivalent mass net-weight representation when saving an unrelated SKU field', async () => {
    const skuCatalog = { key: 'skus', label: '产品规格', nameField: '规格名称', fields: [{ name: '所属产品', type: 'link', target: 'products', single: true, required: true }, { name: '规格名称', type: 'text', derived: true }, { name: '每包装净含量', type: 'number' }, { name: '计量单位', type: 'select', options: ['kg', 'g', 'MT', 'mL', 'L'] }, { name: '包装单位', type: 'select', options: ['箱', '瓶'] }, { name: '每包装净重', type: 'number' }, { name: '净重单位', type: 'select', options: ['g', 'kg', 'MT'] }, { name: '资料状态', type: 'select', options: ['正常', '归档'] }] }
    const productCatalog = { key: 'products', label: '产品', nameField: '产品名称', fields: [{ name: '产品名称', type: 'text' }] }
    const product = { id: 'product-1', kind: 'products', code: 'PRD-001', fields: { '产品名称': '测试原料' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    const sku = { id: 'sku-1', kind: 'skus', code: 'SKU-001', fields: { '所属产品': ['product-1'], '规格名称': '0.5 kg/箱', '每包装净含量': 0.5, '计量单位': 'kg', '包装单位': '箱', '每包装净重': 500, '净重单位': 'g', '资料状态': '正常' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    const skuBoot = { ...boot, catalogs: [...boot.catalogs.filter((item) => item.key !== 'products' && item.key !== 'skus'), productCatalog, skuCatalog], records: [product, sku] }
    window.history.replaceState(null, '', '/trada/folio/?view=skus&record=sku-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => String(url).includes('/bootstrap') ? json(skuBoot) : String(url).includes('/impact') ? json({ references: [] }) : init?.method === 'PUT' ? json({ record: { ...sku, fields: { ...sku.fields, '资料状态': '归档' }, version: 2 } }) : json({ record: sku }))
    renderFolio(); await screen.findByRole('dialog', { name: '编辑产品规格' })
    expect(screen.getByLabelText('每包装净重')).toHaveValue('500')
    fireEvent.click(screen.getByRole('combobox', { name: '选择资料状态' })); fireEvent.click(await screen.findByRole('option', { name: '归档' }))
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }))
    await waitFor(() => {
      const request = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith('/records/skus/sku-1') && init?.method === 'PUT')
      const fields = JSON.parse(String(request?.[1]?.body)).fields
      expect(fields).toMatchObject({ '每包装净含量': 0.5, '计量单位': 'kg', '每包装净重': 500, '净重单位': 'g', '资料状态': '归档' })
      expect(fields).not.toHaveProperty('规格名称')
    })
  })
  it('asks before discarding a dirty edit when switching catalog views', async () => {
    renderFolio(); await screen.findByText('华东集团')
    fireEvent.click(screen.getByRole('button', { name: /^编辑集团名称 · / }))
    fireEvent.change(screen.getByLabelText('集团名称'), { target: { value: '未保存集团' } })
    fireEvent.click(screen.getByRole('button', { name: '主体' }))
    expect(await screen.findByRole('dialog', { name: '放弃未保存修改' })).toBeInTheDocument()
  })
  it('shows the backend sync failure instead of a completed-success message', async () => {
    const failed = { ...boot.sync, lastRun: { status: 'failed', finishedAt: '2026-09-13T00:00:00.000Z', error: '飞书连接失败：SQLSTATE 500' } }
    let bootstrapCount = 0
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => String(url).includes('/bootstrap') ? json(++bootstrapCount === 1 ? boot : { ...boot, sync: failed }) : String(url).includes('/sync/run') && init?.method === 'POST' ? json(failed) : json({ record }))
    renderFolio(); await screen.findByText('华东集团')
    fireEvent.click(screen.getByRole('button', { name: '同步' }))
    expect(await screen.findByText('同步失败，请重试。')).toBeInTheDocument()
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument()
  })
  it('keeps failed Feishu sync separate from a successful application projection without displaying the failed job time', async () => {
    const failed = { ...boot.sync, lastRun: { status: 'failed', finishedAt: '2026-09-13T01:42:00.000Z', error: '产品规格关联无效' } }
    const projection = { configured: true, running: false, lastRun: { id: 'projection-1', status: 'succeeded', error: null, createdAt: '2026-09-13T01:41:00.000Z', finishedAt: '2026-09-13T01:42:00.000Z' }, conflicts: [] }
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => {
      const path = String(url)
      if (path.includes('/bootstrap')) return json({ ...boot, sync: { ...failed, projection } })
      if (path.endsWith('/projection/conflicts')) return json({ conflicts: [] })
      if (path.endsWith('/projection')) return json(projection)
      return json({ record })
    })
    renderFolio()
    const source = await screen.findByRole('button', { name: '飞书资料同步失败' })
    expect(source).toHaveTextContent('失败')
    expect(source).not.toHaveTextContent('2026-09-13')
    expect(await screen.findByRole('button', { name: /应用资料更新最近成功/ })).toHaveTextContent('2026-09-13 09:42')
  })
  it.each([
    ['succeeded', '应用资料更新最近成功', '2026-09-13 09:42'],
    ['failed', '应用资料更新失败', '失败'],
  ])('shows the bootstrap application-update summary to a non-admin after %s', async (status, label, value) => {
    const projection = { configured: true, running: false, lastRun: { id: 'projection-1', status, error: status === 'failed' ? '资料更新冲突' : null, createdAt: '2026-09-13T01:41:00.000Z', finishedAt: '2026-09-13T01:42:00.000Z' }, conflicts: [] }
    const nonAdminBoot = { ...boot, actor: { ...boot.actor, isPlatformAdmin: false }, sync: { ...boot.sync, projection } }
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(nonAdminBoot) : json({ record }))
    renderFolio()
    expect(await screen.findByRole('button', { name: new RegExp(label) })).toHaveTextContent(value)
    expect(vi.mocked(fetch)).not.toHaveBeenCalledWith('/trada/folio/api/projection', expect.anything())
    expect(vi.mocked(fetch)).not.toHaveBeenCalledWith('/trada/folio/api/projection/conflicts', expect.anything())
  })
  it('mounts the shared sync bar as a bottom sticky delivery dock after workspace content', async () => {
    renderFolio()
    const dock = await screen.findByRole('group', { name: '同步和资料操作' })
    expect(dock).toHaveClass('folio-delivery-dock')
    expect(dock.parentElement).toHaveClass('app-shell__main-viewport')
    expect(dock).toContainElement(screen.getByRole('group', { name: '同步状态读数' }))
  })
  it('places location group filter and creation inside the list toolbar without a top WorkspaceTabsPage bar', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=locations')
    renderFolio()
    const dock = await screen.findByRole('group', { name: '同步和资料操作' })
    const toolbar = screen.getByRole('group', { name: '筛选地点' })
    const groupFilter = screen.getByRole('combobox', { name: '按集团筛选地点' })
    const create = screen.getByRole('button', { name: '新建地点' })
    expect(screen.queryByRole('toolbar', { name: '地点集团切换' })).not.toBeInTheDocument()
    expect(toolbar).toContainElement(groupFilter)
    expect(toolbar).toContainElement(create)
    expect(toolbar.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
  it('refreshes synced records and assigned codes from bootstrap without changing the URL', async () => {
    const syncedRecord = { ...record, code: 'GRP-009', fields: { ...record.fields, '集团名称': '同步后集团' }, version: 2 }
    const synced = { ...boot.sync, lastRun: { status: 'completed', finishedAt: '2026-09-13T00:00:00.000Z', error: null } }
    let bootstrapCount = 0
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(++bootstrapCount === 1 ? boot : { ...boot, records: [syncedRecord], sync: synced }) : String(url).includes('/sync/run') ? json(synced) : json({ record }))
    renderFolio(); await screen.findByText('华东集团')
    fireEvent.click(screen.getByRole('button', { name: '同步' }))
    expect(await screen.findByText('同步后集团')).toBeInTheDocument()
    expect(screen.getByText('GRP-009')).toBeInTheDocument()
    expect(window.location.search).toBe('?view=groups')
    expect(bootstrapCount).toBe(2)
  })
  it('preserves an edit started while a sync refresh is still loading', async () => {
    const synced = { ...boot.sync, lastRun: { status: 'completed', finishedAt: '2026-09-13T00:00:00.000Z', error: null } }
    const refreshedRecord = { ...record, code: 'GRP-009', fields: { ...record.fields, '集团名称': '同步后集团' }, version: 2 }
    let bootstrapCount = 0
    let resolveRefresh: (response: Response) => void = () => undefined
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('/bootstrap')) return ++bootstrapCount === 1 ? json(boot) : new Promise<Response>((resolve) => { resolveRefresh = resolve })
      if (String(url).includes('/sync/run')) return json(synced)
      if (init?.method === 'PUT') return json({ record: { ...record, fields: { ...record.fields, '集团名称': '手工修改' } } })
      return json({ record })
    })
    renderFolio(); await screen.findByText('华东集团')
    fireEvent.click(screen.getByRole('button', { name: '同步' }))
    await waitFor(() => expect(bootstrapCount).toBe(2))
    fireEvent.click(screen.getByRole('button', { name: /^编辑集团名称 · / }))
    fireEvent.change(await screen.findByLabelText('集团名称'), { target: { value: '手工修改' } })
    resolveRefresh(json({ ...boot, records: [refreshedRecord], sync: synced }))
    await waitFor(() => expect(screen.getByLabelText('集团名称')).toHaveValue('手工修改'))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => {
      const request = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PUT')
      expect(JSON.parse(String(request?.[1]?.body)).fields['集团名称']).toBe('手工修改')
    })
  })
  it('shows a failed logout retry in the workspace', async () => {
    let attempts = 0
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(boot) : String(url).includes('/auth/logout') ? (attempts += 1, json({ message: '退出失败' }, 500)) : json({ record }))
    renderFolio(); await screen.findByText('华东集团')
    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))
    const retry = await screen.findByRole('button', { name: '重试退出' })
    expect(retry.closest('.workspace')).not.toBeNull()
    fireEvent.click(retry)
    await waitFor(() => expect(attempts).toBe(2))
  })
  it('labels SKU packaging conflict choices as an atomic packaging decision', async () => {
    const sku = { id: 'sku-1', kind: 'skus', code: 'SKU-001', fields: { '规格名称': '500 g/袋' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'conflict', readonlyFields: [] }
    const packagingConflict = { id: 'conflict-1', recordId: 'sku-1', fieldName: '每包装净重', localValue: 0.5, externalValue: 500, baselineValue: 0.5, version: 1, status: 'open' as const }
    const conflictBoot = { ...boot, records: [sku], sync: { ...boot.sync, counts: { ...boot.sync.counts, conflict: 1 }, conflicts: [packagingConflict] } }
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(conflictBoot) : json({ sync: { conflicts: [] } }))
    renderFolio()
    const keepPackaging = await screen.findByRole('button', { name: '保留 Folio 包装' })
    expect(keepPackaging.closest('.folio-conflict')).toHaveTextContent('关联的包装字段会一并处理。')
    expect(screen.getByRole('button', { name: '采用飞书包装' })).toBeInTheDocument()
  })
  it('loads revision history on demand using the repository response shape', async () => {
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(boot) : String(url).includes('/history') ? json({ revisions: [{ recordId: 'group-1', version: 2, fields: record.fields, externalId: null, source: 'manual', actorAuthUserId: 'u1', createdAt: '2026-09-13T00:00:00.000Z' }] }) : json({ record }))
    renderFolio(); await screen.findByText('华东集团')
    fireEvent.click(await screen.findByRole('button', { name: /^查看资料 · / }))
    const dialog = within(screen.getByRole('dialog'))
    const historyRequests = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/history'))
    expect(historyRequests()).toHaveLength(0)
    fireEvent.click(dialog.getByRole('tab', { name: '变更记录' }))
    expect(dialog.queryByRole('button', { name: '保存资料' })).not.toBeInTheDocument()
    expect(await screen.findByText(/版本 2，管理员（当前账号名称），快照记录时间：/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '查看内容' }))
    expect(screen.getByText('u1', { exact: true })).toBeInTheDocument()
    expect(screen.getAllByText('集团名称').length).toBeGreaterThan(1)
    expect(screen.getAllByText('华东集团').length).toBeGreaterThan(1)
    fireEvent.click(dialog.getByRole('button', { name: '版本 2 完整快照' }))
    expect(dialog.getByRole('table', { name: '版本资料快照' })).toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: '按版本号查快照' }))
    expect(dialog.getByRole('table', { name: '版本资料快照' })).toBeInTheDocument()
    fireEvent.click(dialog.getByRole('tab', { name: '资料详情' }))
    fireEvent.click(dialog.getByRole('tab', { name: '变更记录' }))
    expect(historyRequests()).toHaveLength(1)
  })
  it('shows field differences before confirming an uncertain external creation', async () => {
    const uncertain = { record, candidates: [{ externalId: 'feishu-1', code: 'FS-001', fields: { ...record.fields, '集团名称': '飞书华东集团', '资料状态': '归档' } }] }
    const uncertainBoot = { ...boot, sync: { ...boot.sync, counts: { ...boot.sync.counts, uncertain: 1 }, uncertainRecords: [uncertain] } }
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => String(url).includes('/bootstrap') ? json(uncertainBoot) : String(url).includes('/sync/uncertain/group-1/resolve') && init?.method === 'POST' ? json({ record }) : json({ record }))
    renderFolio(); await screen.findByText('待核对新增')
    fireEvent.click(screen.getByRole('button', { name: '核对新增结果' }))
    expect(await screen.findByText('确认所选飞书记录就是这条资料，并采用其当前内容。')).toBeInTheDocument()
    expect(screen.getByText('集团名称：华东集团 → 飞书华东集团；资料状态：正常 → 归档')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认关联此记录' }))
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/trada/folio/api/sync/uncertain/group-1/resolve', expect.objectContaining({ method: 'POST', body: JSON.stringify({ version: 1, externalId: 'feishu-1' }) })))
  })
  it('shows projection values and resolves a source conflict with all CAS versions', async () => {
    const projection = { configured: true, running: false, lastRun: { id: 'job-1', status: 'failed', error: '来源资料已变化', createdAt: '2026-09-13T00:00:00.000Z', finishedAt: '2026-09-13T00:01:00.000Z' }, conflicts: [{ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'customer-1', fieldName: 'name', expected: '原客户', current: '来源客户', desired: 'Folio客户', reason: '来源资料已变化', version: 3, baselineVersion: 5, recordId: 'group-1', recordKind: 'groups', recordVersion: 7, createdAt: '2026-09-13T00:01:00.000Z' }] }
    const projectionBoot = { ...boot, sync: { ...boot.sync, projection } }
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => String(url).includes('/bootstrap') ? json(projectionBoot) : String(url).includes('/projection/conflicts/resolve') && init?.method === 'POST' ? json({ result: { recordId: 'group-1', recordVersion: 7, choice: 'folio' } }) : String(url).includes('/projection/conflicts') ? json({ conflicts: projection.conflicts }) : String(url).endsWith('/projection') ? json(projection) : json({ record }))
    renderFolio(); await screen.findByRole('button', { name: '采用 Folio' })
    expect(screen.getByRole('region', { name: '应用同步' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '采用 Folio' }))
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledWith('/trada/folio/api/projection/conflicts/resolve', expect.objectContaining({ method: 'POST', body: JSON.stringify({ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'customer-1', fieldName: 'name', version: 3, baselineVersion: 5, recordVersion: 7, choice: 'folio' }) })))
  })
  it('keeps Stoka-used SKU packaging fields read-only', async () => {
    const skuCatalog = { key: 'skus', label: '产品规格', nameField: '规格名称', fields: [{ name: '规格名称', type: 'text', required: true }, { name: '包装单位', type: 'text' }, { name: '包装内数量', type: 'number' }, { name: '计量单位', type: 'text' }, { name: '每包装净重（kg）', type: 'number' }] }
    const sku = { id: 'sku-1', kind: 'skus', code: 'SKU-001', fields: { '规格名称': '500ml', '包装单位': '箱', '包装内数量': 12, '计量单位': '瓶', '每包装净重（kg）': 6 }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: ['包装单位', '包装内数量', '计量单位', '每包装净重（kg）'] }
    const skuBoot = { ...boot, catalogs: [...boot.catalogs.filter((item) => item.key !== 'skus'), skuCatalog], records: [sku] }
    window.history.replaceState(null, '', '/trada/folio/?view=skus&record=sku-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(skuBoot) : json({ record: sku }))
    renderFolio()
    expect(await screen.findByText('该规格已用于 Stoka，调整包装请新增规格。')).toBeInTheDocument()
    expect(screen.getByLabelText('包装单位')).toBeDisabled()
    expect(screen.getByLabelText('包装内数量')).toBeDisabled()
  })
  it('uses readable product and SKU labels while keeping codes in their own column', async () => {
    const productCatalog = { key: 'products', label: '产品', nameField: '产品名称', fields: [{ name: '产品名称', type: 'text', required: true }] }
    const skuCatalog = { key: 'skus', label: '产品规格', nameField: '规格名称', fields: [{ name: '所属产品', type: 'link', target: 'products', single: true, required: true }, { name: '规格名称', type: 'text', required: true }] }
    const product = { id: 'product-1', kind: 'products', code: 'PRD-001', fields: { '产品名称': 'QA Folio 产品名称' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    const sku = { id: 'sku-1', kind: 'skus', code: 'SKU-001', fields: { '所属产品': ['product-1'], '规格名称': '500ml' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    const skuBoot = { ...boot, catalogs: [...boot.catalogs.filter((item) => item.key !== 'products' && item.key !== 'skus'), productCatalog, skuCatalog], records: [product, sku] }
    window.history.replaceState(null, '', '/trada/folio/?view=skus&record=sku-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(skuBoot) : json({ record: sku }))
    renderFolio()
    expect(await screen.findByText('QA Folio 产品名称，500ml')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看资料 · SKU-001' })).toHaveClass('folio-code-action')
    const dialog = await screen.findByRole('dialog', { name: '编辑产品规格' })
    expect(within(dialog).getByText('SKU-001')).toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: '选择所属产品' })).toHaveTextContent('QA Folio 产品名称')
  })
  it('passes sourceKind to locate the correct SKU when source records share an id', async () => {
    const sku = { id: 'sku-1', kind: 'skus', code: 'SKU-001', fields: { '规格名称': '500ml' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    window.history.replaceState(null, '', '/trada/folio/?sourceApp=stoka&sourceTable=products&sourceId=shared-id&sourceKind=skus')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(boot) : String(url).includes('/source?') ? json({ record: sku, managedFields: [] }) : json({ record }))
    renderFolio()
    expect(await screen.findByRole('dialog', { name: '编辑产品规格' })).toBeInTheDocument()
    expect(vi.mocked(fetch)).toHaveBeenCalledWith('/trada/folio/api/source?app=stoka&table=products&id=shared-id&kind=skus', expect.objectContaining({ credentials: 'include' }))
    expect(window.location.search).toContain('view=skus&record=sku-1')
  })
  it('does not reopen a source-linked record after closing it, changing catalog, and reloading', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&sourceApp=formdesk&sourceTable=customers&sourceId=customer-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(boot) : String(url).includes('/source?') ? json({ record, managedFields: [] }) : json({ record }))
    const firstView = renderFolio()
    const editor = await screen.findByRole('dialog', { name: '编辑往来集团' })
    fireEvent.click(within(editor).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑往来集团' })).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '主体' }))
    await waitFor(() => expect(window.location.search).toContain('view=entities'))
    firstView.unmount()
    vi.mocked(fetch).mockClear()
    renderFolio()
    await screen.findByRole('button', { name: '主体' })
    await waitFor(() => expect(screen.getByRole('button', { name: '主体' })).toHaveAttribute('aria-current', 'page'))
    expect(screen.queryByRole('dialog', { name: '编辑往来集团' })).not.toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/source?'))).toBe(false)
  })
  it('ignores a source lookup that completes after the user changes catalog', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&sourceApp=formdesk&sourceTable=customers&sourceId=customer-1')
    let resolveSource!: (response: Response) => void
    const sourceResponse = new Promise<Response>((resolve) => { resolveSource = resolve })
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(boot) : String(url).includes('/source?') ? sourceResponse : json({ record }))
    renderFolio()
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/source?'))).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: '主体' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '主体' })).toHaveAttribute('aria-current', 'page'))

    await act(async () => { resolveSource(json({ record, managedFields: [] })) })
    expect(screen.getByRole('button', { name: '主体' })).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('dialog', { name: '编辑往来集团' })).not.toBeInTheDocument()
    expect(window.location.search).toContain('view=entities')
    expect(window.location.search).not.toContain('record=group-1')
  })
  it('ignores a source lookup failure after the user changes catalog', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&sourceApp=formdesk&sourceTable=customers&sourceId=customer-1')
    let rejectSource!: (reason: Error) => void
    const sourceResponse = new Promise<Response>((_, reject) => { rejectSource = reject })
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(boot) : String(url).includes('/source?') ? sourceResponse : json({ record }))
    renderFolio()
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/source?'))).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: '主体' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '主体' })).toHaveAttribute('aria-current', 'page'))

    await act(async () => { rejectSource(new Error('source lookup failed')) })
    expect(screen.queryByText('资料定位失败，请重试。')).not.toBeInTheDocument()
    expect(window.location.search).toContain('view=entities')
  })
  it('keeps a source deep link pending across StrictMode bootstrap responses', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&sourceApp=formdesk&sourceTable=customers&sourceId=customer-1')
    let resolveFirstBootstrap!: (response: Response) => void
    let resolveSecondBootstrap!: (response: Response) => void
    let resolveSource!: (response: Response) => void
    const firstBootstrap = new Promise<Response>((resolve) => { resolveFirstBootstrap = resolve })
    const secondBootstrap = new Promise<Response>((resolve) => { resolveSecondBootstrap = resolve })
    const sourceResponse = new Promise<Response>((resolve) => { resolveSource = resolve })
    let bootstrapCalls = 0
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => {
      if (String(url).includes('/bootstrap')) return ++bootstrapCalls === 1 ? firstBootstrap : secondBootstrap
      return String(url).includes('/source?') ? sourceResponse : json({ record })
    })
    renderFolio(true)
    await waitFor(() => expect(bootstrapCalls).toBe(2))
    await act(async () => { resolveFirstBootstrap(json(boot)) })
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/source?'))).toBe(true))
    await act(async () => { resolveSecondBootstrap(json(boot)) })
    await act(async () => { resolveSource(json({ record, managedFields: [] })) })

    expect(screen.getByRole('dialog', { name: '编辑往来集团' })).toBeInTheDocument()
    expect(window.location.search).toContain('record=group-1')
  })
  it('enters the shared session-expired gate when an authenticated API request returns 401', async () => {
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => String(url).includes('/bootstrap') ? json(boot) : init?.method === 'PUT' ? json({ message: '登录已失效' }, 401) : json({ record }))
    renderFolio(); await screen.findByText('华东集团')
    fireEvent.click(screen.getByRole('button', { name: /^编辑集团名称 · / }))
    fireEvent.change(screen.getByLabelText('集团名称'), { target: { value: '会话失效' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByRole('dialog', { name: '登录已过期' })).toBeInTheDocument()
  })
  it('keeps the session-expired hard gate in embedded mode', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&embed=1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => String(url).includes('/bootstrap') ? json(boot) : init?.method === 'PUT' ? json({ message: '登录已失效' }, 401) : json({ record }))
    renderFolio(); await screen.findByText('华东集团')
    expect(screen.getByRole('main')).toHaveClass('trada-scroll-area', 'folio-embedded')
    expect(screen.getByText('华东集团').closest('.folio-embedded__viewport')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^编辑集团名称 · / }))
    fireEvent.change(screen.getByLabelText('集团名称'), { target: { value: '嵌入会话失效' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByRole('dialog', { name: '登录已过期' })).toBeInTheDocument()
  })
  it('puts creation in the catalog toolbar and keeps sync in the bottom delivery dock', async () => {
    renderFolio()
    const dock = await screen.findByRole('group', { name: '同步和资料操作' })
    expect(dock).toHaveClass('folio-delivery-dock')
    expect(dock.querySelector('.folio-delivery-dock__actions')).toContainElement(screen.getByRole('button', { name: '同步' }))
    expect(screen.getByRole('group', { name: '筛选往来集团' })).toContainElement(screen.getByRole('button', { name: '新建往来集团' }))
    expect(screen.queryByRole('button', { name: '导出共同资料' })).not.toBeInTheDocument()
    expect(document.querySelector('.folio-sync-status')).toBeNull()
    expect(document.querySelector('.workspace-header')).toBeNull()
    expect(screen.getByRole('button', { name: /^查看资料 · / })).toBeInTheDocument()
  })
  it('omits the bottom delivery dock completely in core-pg mode when no secondary actions exist', async () => {
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => {
      if (String(url).includes('/bootstrap')) return json({ ...boot, masterDataMode: 'core-pg' })
      if (String(url).includes('/tasks/counts')) return json({ pending: 0, unread: 0 })
      return json({ record })
    })
    renderFolio()
    await screen.findByText('华东集团')
    expect(screen.queryByRole('group', { name: '同步和资料操作' })).not.toBeInTheDocument()
  })
  it('mounts the bottom delivery dock inside the embedded viewport after catalog content', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&embed=1')
    renderFolio()
    await screen.findByText('华东集团')
    const dock = await screen.findByRole('group', { name: '同步和资料操作' })
    expect(dock.parentElement).toHaveClass('folio-embedded__viewport')
    expect(screen.getByText('华东集团').compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
  it('opens a record from the row and keeps identity cells on one truncated line', async () => {
    const group = { ...record, fields: { ...record.fields, 集团名称: '星双耀集团' } }
    const entity = { id: 'entity-1', kind: 'entities', code: 'ENT-001', fields: { 全名: '星双耀贸易', 简称: null, 所属集团: ['group-1'], 税号: null }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    window.history.replaceState(null, '', '/trada/folio/?view=entities')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json({ ...boot, records: [group, entity] }) : json({ record: entity }))
    renderFolio()
    const identity = await screen.findByTitle('星双耀集团 · GRP-001')
    expect(identity).toHaveClass('folio-reference-link')
    expect(identity).toHaveTextContent('星双耀集团')
    fireEvent.click(within(screen.getByText('星双耀贸易').closest('tr')!).getByRole('button', { name: /^查看资料 · / }))
    const dialog = await screen.findByRole('dialog', { name: '编辑主体' })
    expect(within(dialog).getByText('ENT-001')).toBeInTheDocument()
  })
  it('filters, sorts, and searches every Folio catalog table', async () => {
    const active = { ...record, fields: { ...record.fields, 集团名称: '东海集团' } }
    const inactive = { ...record, id: 'group-2', code: 'GRP-002', fields: { 集团名称: '星双耀集团', 资料状态: '归档', 营业执照: [] }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'pending', readonlyFields: [] }
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json({ ...boot, records: [active, inactive] }) : json({ record }))
    renderFolio()
    await screen.findByText('东海集团')
    fireEvent.click(screen.getByRole('button', { name: '筛选资料状态' }))
    fireEvent.click(await screen.findByRole('option', { name: '归档' }))
    expect(screen.getByText('星双耀集团')).toBeInTheDocument()
    expect(screen.queryByText('东海集团')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '筛选资料状态，已筛选' }))
    fireEvent.click(await screen.findByRole('button', { name: '全部状态' }))
    fireEvent.click(screen.getByRole('button', { name: /^集团名称，/ }))
    const names = screen.getAllByRole('row').slice(1).map((row) => row.textContent)
    expect(names[0]).toContain('东海集团')
    expect(names[1]).toContain('星双耀集团')
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索往来集团' }), { target: { value: 'GRP-002' } })
    expect(screen.getByText('星双耀集团')).toBeInTheDocument()
    expect(screen.queryByText('东海集团')).not.toBeInTheDocument()
  })
  it('shows the product code above the detail tabs and keeps the code read-only in a new row', async () => {
    const productCatalog = { key: 'products', label: '产品', nameField: '产品名称', fields: [{ name: '产品名称', type: 'text', required: true }, { name: '品牌', type: 'text' }, { name: '资料状态', type: 'select', options: ['正常', '归档'] }] }
    const product = { id: 'product-1', kind: 'products', code: 'PRD-001', fields: { 产品名称: '棕榈液油', 品牌: '测试品牌', 资料状态: '正常' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    window.history.replaceState(null, '', '/trada/folio/?view=products&record=product-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json({ ...boot, catalogs: [...boot.catalogs.filter((item) => item.key !== 'products'), productCatalog], records: [product] }) : json({ record: product }))
    renderFolio()
    const dialog = await screen.findByRole('dialog', { name: '编辑产品' })
    expect(dialog.querySelector('.stack')).not.toHaveClass('stack--compact')
    expect(dialog.querySelector('.folio-editor__identity')).toHaveTextContent('PRD-001')
    expect(dialog.querySelector('.modal-actions')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '关闭弹窗' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑产品' })).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: '新建产品' }))
    const row = await screen.findByRole('row', { name: '产品行编辑' })
    expect(within(row).getByText('待编号')).toBeInTheDocument()
    expect(within(row).getByLabelText('产品名称')).toHaveFocus()
  })
  it('suspends sync details while a catalog editor is open', async () => {
    const projection = { configured: true, running: false, lastRun: { id: 'projection-1', status: 'succeeded', error: null, createdAt: '2026-09-13T01:41:00.000Z', finishedAt: '2026-09-13T01:42:00.000Z' }, conflicts: [] }
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json({ ...boot, actor: { ...boot.actor, isPlatformAdmin: false }, sync: { ...boot.sync, projection } }) : json({ record }))
    renderFolio()
    const readout = await screen.findByRole('button', { name: /应用资料更新最近成功/ })
    fireEvent.click(await screen.findByRole('button', { name: /^查看资料 · / }))
    await screen.findByRole('dialog', { name: '编辑往来集团' })
    fireEvent.click(readout)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}T/)
  })
})


describe('Folio activity navigation', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/trada/folio/?view=history&source=qa#activity')
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const path = String(url)
      if (path.includes('/bootstrap')) return json(boot)
      if (path.includes('/tasks/counts')) return json({ counts: { pending: 2, unread: 1 } })
      if (path.includes('/tasks')) return json({ tasks: [], counts: { pending: 2, unread: 1 } })
      if (path.includes('/history')) return json({ changes: [], revisions: [] })
      return json({ record })
    }))
  })
  it('restores activity URLs and uses authorized counts for navigation', async () => {
    renderFolio()
    const nav = await screen.findByRole('navigation', { name: '资料类别' })
    expect(within(nav).getByRole('button', { name: '变更记录' })).toHaveAttribute('aria-current', 'page')
    const tasks = await within(nav).findByRole('button', { name: /待处理事项.*2 条待处理/ })
    expect(tasks.querySelector('.trada-pending-count__visual')).toHaveTextContent('2')
    fireEvent.click(tasks)
    await waitFor(() => expect(window.location.search).toContain('view=tasks'))
    expect(window.location.search).toContain('source=qa')
    expect(window.location.hash).toBe('#activity')
    expect(screen.queryByRole('button', { name: /新建往来集团/ })).not.toBeInTheDocument()
    window.history.replaceState(null, '', '/trada/folio/?view=history&record=group-1&source=qa#activity')
    fireEvent.popState(window)
    expect(await screen.findByRole('dialog', { name: '编辑往来集团' })).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(window.location.search).not.toContain('record='))
    expect(window.location.search).toContain('view=history')
  })
  it('keeps a history deep link while opening its record after bootstrap', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=history&record=group-1')
    renderFolio()
    await screen.findByRole('dialog', { name: '编辑往来集团' })
    expect(window.location.search).toContain('view=history')
    expect(within(screen.getByRole('navigation', { name: '资料类别' })).getByRole('button', { name: '变更记录' })).toHaveAttribute('aria-current', 'page')
  })
})

describe.each(['read-model-preview', 'read-model'] as const)('Folio %s mode', (masterDataMode) => {
  function setup(failed = false) {
    window.history.replaceState(null, '', '/trada/folio/?view=groups')
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => {
      const path = String(url)
      if (path.includes('/bootstrap')) return json({ ...boot, masterDataMode, records: [record, { ...record, id: 'example-entity', kind: 'entities', availability: 'available', fields: { 全名: '验收主体', 资料状态: '正常' } }] })
      if (path.endsWith('/read-model/run')) return failed ? json({ message: '采集失败' }, 503) : json(boot.sync)
      if (path.includes('/contacts')) return json({ contacts: [], revisions: [] })
      if (path.includes('/history')) return json({ changes: [], revisions: [] })
      if (path.includes('/deletion-notices')) return json({ notices: [], canRestore: true })
      if (path.includes('/tasks/counts')) return json({ counts: { pending: 0, unread: 0 } })
      return json({})
    }))
  }
  it('blocks create deep links and opens master records read-only while keeping contacts editable', async () => {
    setup()
    window.history.replaceState(null, '', '/trada/folio/?view=groups&action=create')
    renderFolio()
    await screen.findByText('共同资料仅供查看。')
    expect(screen.queryByText(/预览/)).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建往来集团' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: /^查看资料 · / }))
    const dialog = await screen.findByRole('dialog', { name: '查看往来集团' })
    expect(within(dialog).getByRole('textbox', { name: '集团名称' })).toBeDisabled()
    expect(within(dialog).queryByRole('button', { name: '保存资料' })).not.toBeInTheDocument()
    expect(dialog.querySelector('input[type=file]')).toBeDisabled()
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    fireEvent.click(within(screen.getByRole('navigation', { name: '资料类别' })).getByRole('button', { name: '主体' }))
    const entityRow = await screen.findByRole('row', { name: /验收主体/ })
    fireEvent.click(within(entityRow).getByRole('button', { name: /^查看资料 · / }))
    fireEvent.click(await screen.findByRole('tab', { name: '联系人' }))
    fireEvent.click(await screen.findByRole('button', { name: '新建联系人' }))
    expect(screen.getByRole('button', { name: '保存联系人' })).toBeEnabled()
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method && init.method !== 'GET')).toBe(false)
  })
  it('refreshes through the read-only collection endpoint, never legacy sync', async () => {
    setup()
    renderFolio()
    fireEvent.click(await screen.findByRole('button', { name: '刷新主档' }))
    await screen.findByText('主档已刷新')
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith('/read-model/run') && init?.method === 'POST')).toBe(true)
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/sync/run'))).toBe(false)
  })
  it('shows collection failures without reporting success', async () => {
    setup(true)
    renderFolio()
    fireEvent.click(await screen.findByRole('button', { name: '刷新主档' }))
    expect(await screen.findByText('主档刷新失败，请重试。')).toBeInTheDocument()
    expect(screen.queryByText('主档已刷新')).not.toBeInTheDocument()
  })
  it('keeps task assignment available but removes master-data decisions and linked editor writes', async () => {
    setup()
    const baseFetch = vi.mocked(fetch).getMockImplementation()!
    const task = { id: 'task-1', type: 'feishu_conflict', status: 'unassigned', kind: '飞书同步冲突', label: '集团冲突', recordId: record.id, recordKind: 'groups', assignee: null, version: 1, createdAt: '', updatedAt: '', resolvedAt: null, events: [], readAt: 'read', underlying: { fieldName: '集团名称', baselineValue: '旧名称', localValue: '本地名称', externalValue: '飞书名称' } }
    vi.mocked(fetch).mockImplementation(async (url, init) => (/\/tasks(?:\?|$)/).test(String(url)) ? json({ tasks: [task], counts: { pending: 1, unread: 0 } }) : baseFetch(url, init))
    window.history.replaceState(null, '', '/trada/folio/?view=tasks')
    renderFolio()
    fireEvent.click(await screen.findByRole('button', { name: /飞书同步冲突/ }))
    expect(await screen.findByRole('button', { name: '分配处理人' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: '保留 Folio' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '采用飞书' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '查看关联资料' }))
    const dialog = await screen.findByRole('dialog', { name: '查看往来集团' })
    expect(within(dialog).queryByRole('button', { name: '保存资料' })).not.toBeInTheDocument()
  })
  it('removes legacy conflict choices and retries failed projection using the read-model endpoint', async () => {
    setup()
    const baseFetch = vi.mocked(fetch).getMockImplementation()!
    const projection = { configured: true, running: false, lastRun: { id: 'p1', status: 'failed', error: '消费者暂不可用', createdAt: '', finishedAt: '' }, conflicts: [] }
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      const path = String(url)
      if (path.endsWith('/bootstrap')) return json({ ...boot, masterDataMode, sync: { ...boot.sync, projection, conflicts: [{ id: 'c1', recordId: record.id, fieldName: '集团名称', localValue: '本地名称', externalValue: '飞书名称', version: 1 }] } })
      if (path.endsWith('/projection/conflicts')) return json({ conflicts: [] })
      if (path.endsWith('/projection')) return json(projection)
      if (path.endsWith('/read-model/projection/retry')) return json({ message: '消费者暂不可用' }, 503)
      return baseFetch(url, init)
    })
    renderFolio()
    const retry = await screen.findByRole('button', { name: '重试应用同步' })
    expect(screen.queryByRole('button', { name: '保留 Folio' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '采用飞书' })).not.toBeInTheDocument()
    fireEvent.click(retry)
    expect(await screen.findByText('应用同步重试失败，请重试。')).toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith('/read-model/projection/retry') && init?.method === 'POST')).toBe(true)
  })

  it('keeps deletion notices readable without exposing restore even when the feed grants it', async () => {
    setup()
    const baseFetch = vi.mocked(fetch).getMockImplementation()!
    const notice = { id: 'n1', recordId: record.id, kind: 'groups', code: 'GRP-001', label: '被删除的集团', action: 'deleted', actorName: null, occurredAt: null, detectedAt: '2026-10-04T00:00:00Z', readAt: 'read', affectedApps: [], impact: [], status: 'deleted', needsRestoreBinding: true, version: 1, error: null }
    vi.mocked(fetch).mockImplementation(async (url, init) => String(url).includes('/deletion-notices') ? json({ notices: [notice], canRestore: true }) : baseFetch(url, init))
    renderFolio()
    fireEvent.click(await screen.findByRole('button', { name: /资料变更通知/ }))
    const noticeDialog = await screen.findByRole('dialog', { name: '资料变更通知' })
    expect(await within(noticeDialog).findByRole('article')).toHaveTextContent('GRP-001 被删除的集团')
    expect(screen.queryByRole('button', { name: /恢复|核对并绑定飞书记录/ })).not.toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/restore'))).toBe(false)
  })

})

describe('Folio catalog navigation state', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&keep=qa#list')
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(boot) : String(url).includes('/history') ? json({ revisions: [] }) : json({ counts: { pending: 0, unread: 0 }, notices: [], canRestore: false })))
  })
  it('persists search, status and sort across a remount while preserving unrelated URL context', async () => {
    const first = renderFolio()
    fireEvent.change(await screen.findByRole('searchbox', { name: '搜索往来集团' }), { target: { value: '华东' } })
    fireEvent.click(screen.getByRole('button', { name: '筛选资料状态' }))
    fireEvent.click(await screen.findByRole('option', { name: '正常' }))
    fireEvent.click(screen.getByRole('button', { name: /^集团名称，/ }))
    expect(new URLSearchParams(window.location.search).get('q')).toBe('华东')
    first.unmount(); renderFolio()
    await waitFor(() => expect(screen.getByRole('searchbox', { name: '搜索往来集团' })).toHaveValue('华东'))
    expect(screen.getByRole('button', { name: '筛选资料状态' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: /集团名称/ })).toHaveAttribute('aria-sort', 'ascending')
    expect(window.location.search).toContain('keep=qa'); expect(window.location.hash).toBe('#list')
  })
  it('pushes detail once and restores filtered list and detail through browser Back and Forward', async () => {
    renderFolio()
    fireEvent.change(await screen.findByRole('searchbox', { name: '搜索往来集团' }), { target: { value: '华东' } })
    const before = window.history.length
    fireEvent.click(await screen.findByRole('button', { name: /^查看资料 · / }))
    await screen.findByRole('dialog', { name: '编辑往来集团' })
    expect(window.history.length).toBe(before + 1)
    window.history.back()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('searchbox', { name: '搜索往来集团' })).toHaveValue('华东')
    expect(window.location.pathname).toBe('/trada/folio/')
    window.history.forward()
    await screen.findByRole('dialog', { name: '编辑往来集团' })
    expect(window.location.search).toContain('record=group-1')
  })
  it('normalizes invalid filters without adding history or deleting deep-link context', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&record=group-1&q=华东&status=invalid&sort=secret&order=sideways&keep=qa#list')
    const before = window.history.length
    renderFolio()
    await screen.findByRole('dialog', { name: '编辑往来集团' })
    expect(window.history.length).toBe(before)
    const params = new URLSearchParams(window.location.search)
    expect(params.has('status')).toBe(false); expect(params.has('sort')).toBe(false); expect(params.has('order')).toBe(false)
    expect(params.get('record')).toBe('group-1'); expect(params.get('q')).toBe('华东'); expect(params.get('keep')).toBe('qa')
  })
  it('renders unified product create form in grouped sections with fixed footer in embedCreateMode', async () => {
    const unifiedProduct = {
      key: 'products',
      label: '产品',
      nameField: '产品全名',
      fields: [
        { name: '产品全名', type: 'text', derived: true },
        { name: '产品名称', type: 'text', required: true },
        { name: '品牌', type: 'text' },
        { name: '每包装净含量', type: 'number' },
        { name: '计量单位', type: 'select', options: ['kg', 'g', 'mL', 'L'] },
        { name: '包装单位', type: 'select', options: ['箱', '瓶'] },
        { name: '每包装净重', type: 'number' },
        { name: '净重单位', type: 'select', options: ['g', 'kg'] },
        { name: '资料状态', type: 'select', options: ['正常', '归档'] },
      ],
    }
    const unifiedBoot = { ...boot, catalogs: [...boot.catalogs.filter((item) => item.key !== 'products' && item.key !== 'skus'), unifiedProduct] }
    window.history.replaceState(null, '', '/trada/folio/?view=products&action=create&embed=1&hostTicket=t-1&hostOrigin=' + encodeURIComponent(window.location.origin))
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => String(url).includes('/bootstrap') ? json(unifiedBoot) : json({ record }))
    renderFolio()
    const basicSection = await screen.findByRole('region', { name: '基本信息' })
    const specSection = screen.getByRole('region', { name: '重量规格' })
    const packagingSection = screen.getByRole('region', { name: '包装与状态' })
    expect(within(basicSection).getByLabelText(/产品名称/)).toBeInTheDocument()
    expect(within(basicSection).getByLabelText('品牌')).toBeInTheDocument()
    expect(within(specSection).getByLabelText('每包装净含量')).toBeInTheDocument()
    expect(within(specSection).getByRole('combobox', { name: '选择净含量单位' })).toBeInTheDocument()
    expect(within(packagingSection).getByRole('combobox', { name: '选择包装单位' })).toBeInTheDocument()
    expect(within(packagingSection).getByRole('combobox', { name: '选择资料状态' })).toBeInTheDocument()
    const saveButton = screen.getByRole('button', { name: '保存到 Folio' })
    expect(saveButton.closest('.folio-embed-create__footer')).not.toBeNull()
    expect(saveButton.closest('.folio-embed-create__scroll')).toBeNull()
  })
  it('mounts the shared contract editor modal for Folio contracts with Richer link for trade contracts', async () => {
    const contractsCatalog = {
      key: 'contracts',
      label: '合同',
      nameField: '合同名称',
      fields: [
        { name: '合同名称', type: 'text', required: true },
        { name: '合同类型', type: 'select', required: true, options: ['采购合同', '销售合同', '运输合同', '三方协议'] },
        { name: '资料状态', type: 'select', options: ['正常', '归档'] },
      ],
    }
    const saleContractRecord = { id: 'fc-sale-1', kind: 'contracts', code: 'FC-000003', fields: { 合同名称: '正新销售框架合同', 合同类型: '销售合同', 资料状态: '正常' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    const transportContractRecord = { id: 'fc-trans-1', kind: 'contracts', code: 'FC-000009', fields: { 合同名称: '干线运输合同', 合同类型: '运输合同', 资料状态: '正常' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', readonlyFields: [] }
    const contractsBoot = { ...boot, catalogs: [...boot.catalogs.filter((item) => item.key !== 'contracts'), contractsCatalog], records: [saleContractRecord, transportContractRecord] }
    const editorBootstrap = {
      nextCode: 'FC-000010',
      nextSequence: 10,
      currencies: ['CNY', 'USD', 'HKD', 'EUR'],
      recognition: { available: false, visionReady: false, provider: 'qwen', model: null },
      permissions: { canCreate: true, canEdit: true, canUpload: true },
      groups: [],
      entities: [],
      products: [],
    }
    const saleContractDetail = {
      id: 'fc-sale-1',
      code: 'FC-000003',
      title: '正新销售框架合同',
      contractKind: 'sale',
      documentNature: 'framework',
      status: 'active',
      signedDate: null,
      effectiveDate: null,
      expiryDate: null,
      currency: 'CNY',
      totalAmount: null,
      commercialTermsScope: 'unified',
      taxBasis: 'tax_inclusive',
      tradeTerm: null,
      priceBasis: null,
      paymentDays: null,
      customerGroupId: null,
      predecessorContractId: null,
      notes: '',
      version: 1,
      ownEntityIds: [],
      counterpartyEntityIds: [],
      productQuotas: [],
      files: [],
    }
    const transportContractDetail = {
      ...saleContractDetail,
      id: 'fc-trans-1',
      code: 'FC-000009',
      title: '干线运输合同',
      contractKind: 'transport',
    }
    window.history.replaceState(null, '', '/trada/folio/?view=contracts&record=fc-sale-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request) => {
      const target = String(url)
      if (target.includes('/contract-editor/bootstrap')) return json(editorBootstrap)
      if (target.includes('/contract-editor/contracts/fc-sale-1')) return json({ contract: saleContractDetail })
      if (target.includes('/contract-editor/contracts/fc-trans-1')) return json({ contract: transportContractDetail })
      if (target.includes('/bootstrap')) return json(contractsBoot)
      return json({ record: saleContractRecord, revisions: [] })
    })
    renderFolio()
    const dialog = await screen.findByRole('dialog', { name: '编辑合同 · FC-000003' })
    const richerLink = within(dialog).getByRole('link', { name: /在 Richer 查看商业条款与利润/ })
    expect(richerLink).toHaveAttribute('href', '/trada/richer/?view=globalLedger&q=FC-000003')
    expect(within(dialog).getByRole('tab', { name: '履约进度' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭弹窗' }))

    fireEvent.click(within(screen.getByText('干线运输合同').closest('tr')!).getByRole('button', { name: /^查看资料 · / }))
    const transportDialog = await screen.findByRole('dialog', { name: '编辑合同 · FC-000009' })
    expect(within(transportDialog).queryByRole('link', { name: /在 Richer 查看商业条款与利润/ })).not.toBeInTheDocument()
    fireEvent.click(within(transportDialog).getByRole('button', { name: '关闭弹窗' }))

    fireEvent.click(screen.getByRole('button', { name: '新建合同' }))
    const createDialog = await screen.findByRole('dialog', { name: '新建合同' })
    expect(await within(createDialog).findByText('FC-000010')).toBeInTheDocument()
    expect(within(createDialog).getByText('整份合同统一')).toBeInTheDocument()
    expect(within(createDialog).getByText('按产品分别设置')).toBeInTheDocument()
  })

  it('renders an inline CopyButton for the record code and uses hold-confirm when archiving a referenced record', async () => {
    window.history.replaceState(null, '', '/trada/folio/?view=groups&record=group-1')
    vi.mocked(fetch).mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url)
      if (target.includes('/bootstrap')) return json(boot)
      if (target.includes('/impact')) return json({ references: [{ kind: 'entities', id: 'entity-1', code: 'FE-000001', label: '主体甲' }] })
      if (init?.method === 'PUT') return json({ record: { ...record, version: 2, fields: { ...record.fields, 资料状态: '归档' } } })
      return json({ record, revisions: [] })
    })
    renderFolio()

    const dialog = await screen.findByRole('dialog', { name: '编辑往来集团' })
    const copyBtn = within(dialog).getByRole('button', { name: '复制编号 GRP-001' })
    expect(copyBtn).toHaveClass('trada-copy-button')

    fireEvent.click(within(dialog).getByRole('combobox', { name: '选择资料状态' }))
    fireEvent.click(await screen.findByRole('option', { name: '归档' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '保存资料' }))

    const confirmDialog = await screen.findByRole('dialog', { name: '确认归档资料' })
    const holdBtn = within(confirmDialog).getByRole('button', { name: '确认归档' })
    expect(holdBtn).toHaveClass('trada-hold-button')
  })
})
