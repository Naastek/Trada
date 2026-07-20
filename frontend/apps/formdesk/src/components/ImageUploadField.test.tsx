import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { ImageUploadField } from './ImageUploadField'

describe('ImageUploadField', () => {
  it('accepts an image dropped onto the upload area', () => {
    const onFile = vi.fn()
    const file = new File(['stamp'], 'stamp.png', { type: 'image/png' })

    render(<ImageUploadField label="用章图片" onFile={onFile} />)
    fireEvent.drop(screen.getByRole('button', { name: '用章图片上传区' }), {
      dataTransfer: { files: [file] },
    })

    expect(onFile).toHaveBeenCalledWith(file)
  })

  it('opens the hidden image picker with click, Enter, and Space', async () => {
    const user = userEvent.setup()
    const inputClick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => undefined)

    render(<ImageUploadField label="用章图片" onFile={vi.fn()} />)
    const uploadArea = screen.getByRole('button', { name: '用章图片上传区' })

    await user.click(uploadArea)
    await user.keyboard('{Enter}')
    await user.keyboard(' ')

    expect(inputClick).toHaveBeenCalledTimes(3)
  })

  it('accepts a clipboard image after the upload area is focused', async () => {
    const onFile = vi.fn()
    const clipboardFile = new File(['stamp'], '', { type: 'image/png' })

    render(<ImageUploadField label="签名图片" onFile={onFile} />)
    const uploadArea = screen.getByRole('button', { name: '签名图片上传区' })
    await userEvent.click(uploadArea)
    fireEvent.paste(uploadArea, {
      clipboardData: {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => clipboardFile }],
      },
    })

    expect(onFile).toHaveBeenCalledWith(expect.objectContaining({ name: '粘贴的图片.png', type: 'image/png' }))
  })

  it('rejects non-image drops', () => {
    const onFile = vi.fn()
    const onReject = vi.fn()

    render(<ImageUploadField label="用章图片" onFile={onFile} onReject={onReject} />)
    fireEvent.drop(screen.getByRole('button', { name: '用章图片上传区' }), {
      dataTransfer: { files: [new File(['notes'], 'notes.txt', { type: 'text/plain' })] },
    })

    expect(onFile).not.toHaveBeenCalled()
    expect(onReject).toHaveBeenCalledWith('请上传图片文件。')
  })
})
