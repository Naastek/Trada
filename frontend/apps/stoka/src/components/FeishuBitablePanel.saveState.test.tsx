// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FeishuBitablePanel } from './FeishuBitablePanel'
import { fallbackUnconfiguredStatus, ORDER_MAPPING_FIELDS, PLAN_MAPPING_FIELDS, type FeishuBitablePublicStatus } from '../feishuBitable'

beforeEach(() => {
  const store = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value) },
    removeItem: (key: string) => { store.delete(key) },
  } })
  window.history.replaceState(null, '', '?view=settings&section=feishu')
})
afterEach(() => vi.unstubAllGlobals())

it.each(['plans', 'orders'] as const)('explains why refreshing %s disables save and enables it after the missing warehouse is selected', async (table) => {
  const user = userEvent.setup()
  const fields = table === 'plans' ? PLAN_MAPPING_FIELDS : ORDER_MAPPING_FIELDS
  const base = fallbackUnconfiguredStatus()
  const mapping = Object.fromEntries(fields.map(field => [field.key, field.title]))
  let refreshed = false
  let finishSave: (() => void) | undefined
  const status = (): FeishuBitablePublicStatus => ({
    ...base,
    tables: { ...base.tables, [table]: { ...base.tables[table], tableId: table } },
    mapping: { ...base.mapping, [table]: { ...mapping, warehouseMapping: { 'SHEKOU HUANGPU': 'wh-hp' } } },
    discoveredTables: [{
      tableId: table, tableName: table, fieldNames: fields.map(field => field.title),
      fields: [{ fieldId: 'wh', fieldName: '港口大仓', type: 'singleSelect', options: refreshed ? ['SHEKOU HUANGPU', 'HUANGPU'] : ['SHEKOU HUANGPU'] }],
    }],
  })
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    let payload: unknown = status()
    if (path === '/api/warehouses') payload = { rows: [{ id: 'wh-hp', warehouse_name: '广州黄埔/深圳蛇口仓', warehouse_code: 'HP', port_name: '黄埔/蛇口', status: 'active' }] }
    if (path === '/api/customers' || path === '/api/products') payload = { rows: [] }
    if (path === '/api/feishu-bitable/probe') {
      refreshed = true
      payload = status()
    }
    if (path === '/api/feishu-bitable/settings' && init?.method === 'PUT') {
      await new Promise<void>(resolve => { finishSave = resolve })
      payload = { ...status(), mapping: JSON.parse(String(init.body)).mapping }
    }
    return new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<FeishuBitablePanel variant="settings" canManage draftOwnerId="save-state-demo" />)
  const label = table === 'plans' ? '计划列映射' : '订单列映射'
  await user.click(await screen.findByRole('button', { name: `配置${label}` }))
  const dialog = within(await screen.findByRole('dialog', { name: `配置${label}` }))
  await waitFor(() => expect(dialog.getByRole('button', { name: `保存${label}` })).toBeEnabled())
  await user.click(dialog.getByRole('button', { name: '刷新飞书字段与选项' }))
  await waitFor(() => expect(dialog.getByRole('button', { name: `保存${label}` })).toBeDisabled())
  expect(dialog.getByText('请完成港口大仓映射：HUANGPU。')).toBeInTheDocument()
  await user.click(dialog.getByRole('combobox', { name: 'HUANGPU' }))
  await user.click(await screen.findByRole('option', { name: /广州黄埔\/深圳蛇口仓/ }))
  expect(dialog.queryByText('请完成港口大仓映射：HUANGPU。')).not.toBeInTheDocument()
  expect(dialog.getByRole('button', { name: `保存${label}` })).toBeEnabled()
  await user.click(dialog.getByRole('button', { name: `保存${label}` }))
  expect(dialog.getByRole('button', { name: `保存${label}` })).toBeDisabled()
  expect(dialog.getByRole('button', { name: `保存${label}` })).toHaveAttribute('aria-busy', 'true')
  expect(dialog.getByText('正在处理飞书配置，请稍候。')).toBeInTheDocument()
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1)
  finishSave?.()
  await waitFor(() => expect(dialog.getByRole('button', { name: `保存${label}` })).toBeEnabled())
})
