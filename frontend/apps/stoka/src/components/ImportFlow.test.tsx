// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ImportForm } from './ImportFlow'

describe('ImportForm', () => {
  it('renders sheet and warehouse context without showing a zero row number', () => {
    render(
      <ImportForm
        confirmDisabled
        errors={[
          { sheetName: '土维艺', rowNumber: 4, sourceWarehouseValue: 'HUANGPU', message: '源仓库值未映射到系统仓库' },
          { sheetName: '说明', rowNumber: 0, message: '数据文件缺少模板要求的 Sheet' },
        ]}
        file={null}
        fileLabel="库存文件"
        filePlaceholder="请选择库存文件"
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        onFileSelect={vi.fn()}
        onPreview={vi.fn()}
        previewLabel="预检"
      />,
    )

    expect(screen.getByText('工作表「土维艺」第 4 行（来源仓库：HUANGPU）：源仓库值未映射到系统仓库')).toBeInTheDocument()
    expect(screen.getByText('工作表「说明」：数据文件缺少模板要求的 Sheet')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '预检' })).not.toBeInTheDocument()
  })

  it('shows a retry action only after a failed preview', () => {
    const onPreview = vi.fn((event: { preventDefault(): void }) => event.preventDefault())
    render(
      <ImportForm
        confirmDisabled
        file={new File(['xlsx'], 'broken.xlsx')}
        fileLabel="库存文件"
        filePlaceholder="请选择库存文件"
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        onFileSelect={vi.fn()}
        onPreview={onPreview}
        previewLabel="重新预检"
        showPreviewAction
      />,
    )

    expect(screen.getByRole('button', { name: '重新预检' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '确认同步' })).toBeDisabled()
  })
})
