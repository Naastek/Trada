// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { InventoryPage } from './InventoryPage'

const baseTemplate = {
  id: 'TPL-ORIGINAL', name: '原模板', isDefault: true,
  totalRowPolicy: 'ignore', warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton',
  sheetProductMappings: { 库存表: 'SKU-A' }, ignoredSheetNames: ['说明'],
  warehouseMappings: { SHANGHAI: 'WH-A', OLD: 'WH-A' },
}
const data: AppData = {
  ...emptyData,
  products: ['A', 'B'].map((key) => ({
    id: `SKU-${key}`, product_code: key, product_name: `产品${key}`, product_family: '测试',
    specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100',
    shelf_life_days: null, min_production_qty: null, status: 'active',
  })),
  warehouses: ['A', 'B'].map((key) => ({
    id: `WH-${key}`, warehouse_code: key, warehouse_name: `仓库${key}`, port_name: `港口${key}`,
    region: '华东', warehouse_type: '港口大仓', status: 'active',
  })),
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}
function setup(template: Omit<typeof baseTemplate, 'warehouseMappings'> & { warehouseMappings: Record<string, string | null> } = baseTemplate, override?: (url: string, init?: RequestInit) => Promise<Response> | undefined) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const response = override?.(url, init)
    if (response) return response
    if (url === '/api/inventory-import-templates' && init?.method === 'POST') {
      return json({ row: { ...JSON.parse(String(init.body)), id: 'TPL-NEW' } })
    }
    if (url === '/api/inventory-import-templates') return json({ rows: [template] })
    return json({ rows: [] })
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<InventoryPage data={data} reload={async () => undefined} canReadTransit={false} />)
  return fetchMock
}
async function openEditor() {
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: '管理导入模板' }))
  const dialog = await screen.findByRole('dialog', { name: '库存导入模板管理' })
  await waitFor(() => expect(within(dialog).getByRole('button', { name: '修改规则' })).toBeEnabled())
  await user.click(within(dialog).getByRole('button', { name: '修改规则' }))
  return { user, dialog }
}
function posts(fetchMock: ReturnType<typeof setup>) {
  return fetchMock.mock.calls.filter(([url, init]) => url === '/api/inventory-import-templates' && init?.method === 'POST')
}

describe('inventory template manager', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', window.location.pathname)
  })

  it('edits saved product and warehouse mappings without a file and creates a separate template', async () => {
    const fetchMock = setup()
    const { user, dialog } = await openEditor()
    expect(within(dialog).getByLabelText('模板名称')).toHaveValue('原模板（修订）')
    expect(within(dialog).getByRole('table', { name: '工作表与产品映射' })).toHaveTextContent('说明')
    await user.click(within(dialog).getByRole('combobox', { name: '选择工作表「库存表」对应产品或处理方式' }))
    await user.click(screen.getByRole('option', { name: '产品B' }))
    await user.click(within(dialog).getByRole('combobox', { name: '选择仓库映射：SHANGHAI' }))
    await user.click(screen.getByRole('option', { name: '仓库B' }))
    await user.click(within(dialog).getByRole('button', { name: '保存为新模板' }))
    await waitFor(() => expect(posts(fetchMock)).toHaveLength(1))
    const body = JSON.parse(String(posts(fetchMock)[0][1]?.body))
    expect(body).toMatchObject({
      name: '原模板（修订）', isDefault: false, sheetProductMappings: { 库存表: 'SKU-B' },
      ignoredSheetNames: ['说明'], warehouseMappings: { SHANGHAI: 'WH-B', OLD: 'WH-A' },
    })
    expect(body).not.toHaveProperty('id')
    expect(baseTemplate.sheetProductMappings.库存表).toBe('SKU-A')
    expect(baseTemplate.warehouseMappings.SHANGHAI).toBe('WH-A')
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/inspect'))).toBe(false)
    expect(await within(dialog).findByRole('status')).toHaveTextContent('原模板和历史导入规则已保留')
  })

  it('does not silently rewrite a legacy format and requires an explicit conversion before saving', async () => {
    const fetchMock = setup({ ...baseTemplate, warehouseColumn: 'D', quantityColumn: 'F', dataStartRow: 5, quantityUnit: 'kilogram', totalRowPolicy: 'include' }, (url) => url.includes('/inspect') ? Promise.resolve(json({ sheets: [
      { sheetName: '库存表', columns: [{ column: 'B', header: '仓库', distinctValues: ['SHANGHAI'] }, { column: 'C', header: '库存（吨）', distinctValues: ['2'] }] },
    ] })) : undefined)
    const { user, dialog } = await openEditor()
    const rules = within(dialog).getByRole('region', { name: '文件读取规则' })
    expect(rules).toHaveTextContent('D 列')
    expect(rules).toHaveTextContent('合计行计入数据')
    await user.click(within(dialog).getByRole('button', { name: '保存为新模板' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('转换为统一导入格式')
    expect(posts(fetchMock)).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: '转换为统一导入格式' }))
    expect(rules).toHaveTextContent('统一导入 · 固定格式')
    await user.click(within(dialog).getByRole('button', { name: '保存为新模板' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('请上传符合统一格式的样例文件')
    expect(posts(fetchMock)).toHaveLength(0)
    await user.upload(within(dialog).getByLabelText('用于识别工作表的库存文件'), new File(['file'], 'converted.xlsx'))
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: '选择仓库映射：SHANGHAI' })).toBeEnabled())
    await user.click(within(dialog).getByRole('button', { name: '保存为新模板' }))
    await waitFor(() => expect(posts(fetchMock)).toHaveLength(1))
    expect(JSON.parse(String(posts(fetchMock)[0][1]?.body))).toMatchObject({ warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton', totalRowPolicy: 'ignore' })
  })

  it('keeps unmapped and inactive targets visible and blocks saving', async () => {
    const fetchMock = setup({ ...baseTemplate, warehouseMappings: { SHANGHAI: 'WH-INACTIVE', OLD: '' } })
    const { dialog } = await openEditor()
    expect(within(dialog).getByText('原仓库未启用，请重新选择')).toBeInTheDocument()
    expect(within(dialog).getByText('未映射，请选择对应仓库')).toBeInTheDocument()
    fireEvent.submit(within(dialog).getByRole('button', { name: '保存为新模板' }).closest('form')!)
    expect(within(dialog).getByRole('alert')).toHaveTextContent('未映射或未启用')
    expect(posts(fetchMock)).toHaveLength(0)
  })

  it('prunes absent mappings only when a new file is supplied and preserves explicit ignored sheets', async () => {
    const fetchMock = setup(baseTemplate, (url) => url.includes('/inspect') ? Promise.resolve(json({ sheets: [
      { sheetName: '库存表', columns: [{ column: 'B', header: '仓库', distinctValues: ['SHANGHAI', 'NEW'] }, { column: 'C', header: '库存', distinctValues: ['2'] }] },
      { sheetName: '说明', columns: [{ column: 'A', header: '说明', distinctValues: ['提示'] }] },
    ] })) : undefined)
    const { user, dialog } = await openEditor()
    await user.upload(within(dialog).getByLabelText('用于识别工作表的库存文件'), new File(['file'], 'sample.xlsx'))
    const source = await within(dialog).findByRole('combobox', { name: '选择仓库映射：NEW' })
    expect(within(dialog).queryByRole('combobox', { name: '选择仓库映射：OLD' })).not.toBeInTheDocument()
    await user.click(source)
    await user.click(screen.getByRole('option', { name: '仓库B' }))
    await user.click(within(dialog).getByRole('button', { name: '保存为新模板' }))
    await waitFor(() => expect(posts(fetchMock)).toHaveLength(1))
    expect(JSON.parse(String(posts(fetchMock)[0][1]?.body))).toMatchObject({ warehouseMappings: { SHANGHAI: 'WH-A', NEW: 'WH-B' }, ignoredSheetNames: ['说明'] })
    expect(JSON.parse(String(posts(fetchMock)[0][1]?.body)).warehouseMappings).not.toHaveProperty('OLD')
  })

  it('never saves stale rules after a failed sample scan and retains the draft after a save error', async () => {
    const fetchMock = setup(baseTemplate, (url, init) => {
      if (url.includes('/inspect')) return Promise.resolve(json({ message: '文件无法读取' }, 400))
      if (init?.method === 'POST') return Promise.resolve(json({ message: '模板名称已存在' }, 400))
    })
    const { user, dialog } = await openEditor()
    await user.click(within(dialog).getByRole('button', { name: '保存为新模板' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('模板名称已存在')
    expect(within(dialog).getByLabelText('模板名称')).toHaveValue('原模板（修订）')
    await user.upload(within(dialog).getByLabelText('用于识别工作表的库存文件'), new File(['file'], 'bad.xlsx'))
    await waitFor(() => expect(within(dialog).getByText('文件无法读取')).toBeInTheDocument())
    await user.click(within(dialog).getByRole('button', { name: '保存为新模板' }))
    expect(posts(fetchMock)).toHaveLength(1)
    expect(within(dialog).getByRole('alert')).toHaveTextContent('样例文件读取失败')
  })

  it('explains why the last template cannot be deleted and hides management from readers', async () => {
    setup()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '管理导入模板' }))
    const dialog = await screen.findByRole('dialog', { name: '库存导入模板管理' })
    expect(await within(dialog).findByText('至少保留一份模板，当前模板暂不能删除。')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '删除模板' })).toBeDisabled()
  })

  it('normalizes legacy source names once and requires resolving conflicting aliases', async () => {
    const fetchMock = setup({ ...baseTemplate, warehouseMappings: { 'SHANGHAI': 'WH-A', 'shanghai': 'WH-B', 'OLD': 'WH-A' } })
    const { user, dialog } = await openEditor()
    expect(within(dialog).getAllByRole('combobox', { name: '选择仓库映射：SHANGHAI' })).toHaveLength(1)
    expect(within(dialog).getByText('未映射，请选择对应仓库')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('combobox', { name: '选择仓库映射：SHANGHAI' }))
    await user.click(screen.getByRole('option', { name: '仓库B' }))
    await user.click(within(dialog).getByRole('button', { name: '保存为新模板' }))
    await waitFor(() => expect(posts(fetchMock)).toHaveLength(1))
    expect(JSON.parse(String(posts(fetchMock)[0][1]?.body)).warehouseMappings).toEqual({ SHANGHAI: 'WH-B', OLD: 'WH-A' })
  })

  it('does not offer template management to a read-only user', () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ rows: [] })))
    render(<InventoryPage data={data} reload={async () => undefined} canEdit={false} canReadTransit={false} />)
    expect(screen.queryByRole('button', { name: '管理导入模板' })).not.toBeInTheDocument()
  })
})
