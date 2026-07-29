import { fireEvent, render as renderWithTestingLibrary, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { PdfExportSettingsPage } from './PdfExportSettingsPage'
import { selectChoice } from '../testChoice'
import { EXPENSES_TOAST_EVENT } from './toastEvents'

const api = vi.hoisted(() => ({ fetchPdfExportSettings: vi.fn(), savePdfExportSettings: vi.fn() }))
vi.mock('../api/client', () => api)

function render() {
  return renderWithTestingLibrary(
    <ToastProvider eventName={EXPENSES_TOAST_EVENT}>
      <PdfExportSettingsPage />
    </ToastProvider>,
  )
}

describe('PdfExportSettingsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    const config = { separator: '/', top_left: { fields: ['sequence'] }, top_right: { fields: ['filename'] }, bottom_left: { fields: ['category'] }, bottom_right: { fields: ['amount'] } }
    api.fetchPdfExportSettings.mockResolvedValue({ can_manage: true, config })
    api.savePdfExportSettings.mockImplementation(async (next: unknown) => ({ can_manage: true, config: next }))
  })

  it('combines multiple fields while applying one separator to all four corners', async () => {
    render()
    fireEvent.click(await screen.findByRole('checkbox', { name: '左上角 报销日期' }))
    expect(screen.getAllByRole('combobox', { name: '统一分隔符' })).toHaveLength(1)
    selectChoice(screen.getByLabelText('统一分隔符'), '-')
    fireEvent.click(screen.getByRole('button', { name: '保存导出设置' }))
    await waitFor(() => expect(api.savePdfExportSettings).toHaveBeenCalledWith({
      separator: '-',
      top_left: { fields: ['sequence', 'reimbursement_date'] },
      top_right: { fields: ['filename'] },
      bottom_left: { fields: ['category'] },
      bottom_right: { fields: ['amount'] },
    }))
    expect(await screen.findByText('系统导出设置已保存，所有用户后续导出都会使用该配置。')).toHaveClass('trada-toast--success')
  })

  it('keeps the unsaved draft visible and retryable when saving fails', async () => {
    api.savePdfExportSettings.mockRejectedValueOnce(new Error('保存服务暂不可用'))
    render()
    fireEvent.click(await screen.findByRole('checkbox', { name: '左上角 报销日期' }))
    fireEvent.click(screen.getByRole('button', { name: '保存导出设置' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('保存服务暂不可用')
    expect(screen.getByRole('alert')).toHaveClass('trada-toast--error')
    expect(screen.getByRole('checkbox', { name: '左上角 报销日期' })).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: '保存导出设置' }))
    await waitFor(() => expect(api.savePdfExportSettings).toHaveBeenCalledTimes(2))
  })
})
