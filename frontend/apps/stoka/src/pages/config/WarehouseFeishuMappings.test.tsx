import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WarehouseFeishuMappings } from './WarehouseFeishuMappings'
import { requestJson, putJson } from '../../api/client'
vi.mock('../../api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../api/client')>(),
  requestJson: vi.fn(),
  putJson: vi.fn(),
}))
vi.mock('../../components/toastEvents', () => ({ dispatchToast: vi.fn() }))
const initial = { active: true, revision: 'r1', selected: [], options: [{ value: 'SHANGHAI', warehouseId: null, present: true }, { value: 'DALIAN', warehouseId: 'other', present: true }] }
beforeEach(() => { vi.resetAllMocks(); vi.mocked(requestJson).mockResolvedValue(initial); vi.mocked(putJson).mockResolvedValue({ saved: true }) })
describe('warehouse Feishu mappings', () => {
  it('offers three source fields, saves the chosen warehouse only and reloads saved state', async () => {
    const user = userEvent.setup()
    render(<WarehouseFeishuMappings warehouseId="WH-001" />)
    await user.click(await screen.findByRole('combobox', { name: '库存与船期仓库' }))
    await user.click(screen.getByText('SHANGHAI'))
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: '保存库存与船期仓库匹配' }))
    await waitFor(() => expect(putJson).toHaveBeenCalledWith('/api/warehouses/WH-001/feishu-mappings/inventory', { revision: 'r1', selected: ['SHANGHAI'] }))
    expect(screen.getByRole('combobox', { name: '计划仓库' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '订单仓库' })).toBeInTheDocument()
  })
  it('shows read failures and offers retry without presenting empty mappings as success', async () => {
    vi.mocked(requestJson).mockRejectedValue(new Error('无法连接飞书'))
    const user = userEvent.setup()
    render(<WarehouseFeishuMappings warehouseId="WH-001" />)
    expect(await screen.findAllByText('无法连接飞书')).toHaveLength(3)
    expect(screen.queryByRole('button', { name: '保存库存与船期仓库匹配' })).not.toBeInTheDocument()
    vi.mocked(requestJson).mockResolvedValue(initial)
    await user.click(screen.getByRole('button', { name: '刷新库存与船期仓库' }))
    expect(await screen.findByRole('combobox', { name: '库存与船期仓库' })).toBeInTheDocument()
  })
})
