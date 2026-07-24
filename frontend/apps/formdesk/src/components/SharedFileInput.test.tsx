import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { FileInput } from '@trada/ui/form'

describe('shared FileInput behavior', () => {
  it('opens the picker once for click, Enter, and Space', async () => {
    const user = userEvent.setup()
    const inputClick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined)

    render(<FileInput file={null} label="附件" placeholder="支持 PDF" onFileSelect={vi.fn()} />)
    const uploadArea = screen.getByRole('button', { name: '附件上传区' })

    await user.click(uploadArea)
    await user.keyboard('{Enter}')
    await user.keyboard(' ')

    expect(inputClick).toHaveBeenCalledTimes(3)
    inputClick.mockRestore()
  })

  it('accepts dropped files and names an unnamed clipboard image', () => {
    const onFileSelect = vi.fn()
    const { rerender } = render(
      <FileInput accept="image/*" file={null} label="用章图片" placeholder="支持图片" onFileSelect={onFileSelect} />,
    )
    const uploadArea = screen.getByRole('button', { name: '用章图片上传区' })
    const dropped = new File(['stamp'], 'stamp.png', { type: 'image/png' })

    fireEvent.drop(uploadArea, { dataTransfer: { files: [dropped] } })
    expect(onFileSelect).toHaveBeenLastCalledWith(dropped)

    const clipboardFile = new File(['stamp'], '', { type: 'image/png' })
    fireEvent.paste(uploadArea, {
      clipboardData: {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => clipboardFile }],
      },
    })
    expect(onFileSelect).toHaveBeenLastCalledWith(
      expect.objectContaining({ name: '粘贴的图片.png', type: 'image/png' }),
    )

    rerender(
      <FileInput accept="image/*" file={dropped} label="用章图片" placeholder="支持图片" onFileSelect={onFileSelect} />,
    )
    expect(screen.getByRole('button', { name: '用章图片上传区' })).toHaveAccessibleDescription('stamp.png')
  })

  it('filters multiple files, reports rejected formats, and blocks disabled interaction', async () => {
    const user = userEvent.setup()
    const onFilesSelect = vi.fn()
    const onReject = vi.fn()
    const pdf = new File(['pdf'], 'invoice.pdf', { type: 'application/pdf' })
    const text = new File(['text'], 'notes.txt', { type: 'text/plain' })
    const { rerender } = render(
      <FileInput
        accept="application/pdf,.pdf"
        files={[]}
        label="报销文件"
        multiple
        placeholder="支持 PDF"
        onFilesSelect={onFilesSelect}
        onReject={onReject}
      />,
    )
    const uploadArea = screen.getByRole('button', { name: '报销文件上传区' })

    fireEvent.drop(uploadArea, { dataTransfer: { files: [pdf, text] } })
    expect(onFilesSelect).toHaveBeenCalledWith([pdf])
    expect(onReject).toHaveBeenCalledWith('已忽略不支持的文件。')

    const inputClick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined)
    rerender(
      <FileInput
        accept="application/pdf,.pdf"
        disabled
        files={[]}
        label="报销文件"
        multiple
        placeholder="支持 PDF"
        onFilesSelect={onFilesSelect}
        onReject={onReject}
      />,
    )
    const disabledArea = screen.getByRole('button', { name: '报销文件上传区' })
    await user.click(disabledArea)
    fireEvent.keyDown(disabledArea, { key: 'Enter' })
    fireEvent.drop(disabledArea, { dataTransfer: { files: [pdf] } })
    fireEvent.paste(disabledArea, { clipboardData: { items: [{ kind: 'file', type: 'application/pdf', getAsFile: () => pdf }] } })

    expect(inputClick).not.toHaveBeenCalled()
    expect(onFilesSelect).toHaveBeenCalledTimes(1)
    inputClick.mockRestore()
  })

  it('shows a local format error when the caller does not provide an error handler', () => {
    render(<FileInput accept="image/*" file={null} label="签名图片" placeholder="支持图片" onFileSelect={vi.fn()} />)

    fireEvent.drop(screen.getByRole('button', { name: '签名图片上传区' }), {
      dataTransfer: { files: [new File(['notes'], 'notes.txt', { type: 'text/plain' })] },
    })

    expect(screen.getByRole('alert')).toHaveTextContent('文件格式不支持。')
  })
})
