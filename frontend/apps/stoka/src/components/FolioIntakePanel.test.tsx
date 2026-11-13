import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FolioIntakePanel } from './FolioIntakePanel'
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
it('shows pending warehouse facts to readers and keeps unsaved domain settings when refreshing fails', async () => {
  let fail = false
  vi.stubGlobal('fetch', async () => fail ? new Response(JSON.stringify({ message: '目录读取失败' }), { status: 503 }) : new Response(JSON.stringify({ records: [{ sourceId: 'wh1', resource: 'warehouses', fields: { warehouseName: 'QA 真实仓库', region: '华东' }, missingFields: ['港口', '仓库类型'], registrationStatus: 'active' }] }), { status: 200 }))
  const view = render(<FolioIntakePanel resource="all" canConfigure={false} />)
  fireEvent.click(await screen.findByRole('button', { name: '查看待配置详情' }))
  expect(await screen.findByText(/QA 真实仓库/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '保存业务配置' })).toBeNull()
  view.rerender(<FolioIntakePanel resource="warehouses" canConfigure />)
  fireEvent.change(screen.getByLabelText('港口'), { target: { value: '真实港口' } })
  fail = true; fireEvent(window, new Event('focus'))
  expect(await screen.findByText('目录读取失败')).toBeInTheDocument()
  expect(screen.getByLabelText('港口')).toHaveValue('真实港口')
})
