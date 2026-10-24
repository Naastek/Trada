import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { SealAssetVersion } from '../../shared/types'
import { StampAssetList } from './StampAssetList'

const asset: SealAssetVersion = {
  id: 'stamp-version-1', assetId: 'stamp-1', kind: 'stamp', name: '示例合同章',
  folderId: 'folder-1', ownerAuthUserId: 'admin', imageHash: 'image-1',
  widthPx: 200, heightPx: 200, defaultRotation: 0, enabled: true, createdAt: '',
}

function props(overrides = {}) {
  return {
    assets: [asset], folders: [{ id: 'folder-1', kind: 'stamp' as const, name: '示例公司', createdAt: '' }],
    showFolders: true, selectedAssetId: '', editingAssetId: '', saving: false,
    canManage: () => true, renderEditor: () => <div>编辑表单</div>,
    onSelect: vi.fn(), onPaste: vi.fn(() => true), onEdit: vi.fn(),
    onImageSettings: vi.fn(), onReplace: vi.fn(), onDelete: vi.fn(), onReject: vi.fn(),
    ...overrides,
  }
}

describe('StampAssetList', () => {
  it('shows folder context in all stamps and removes it after choosing a folder', () => {
    const callbacks = props()
    const { rerender } = render(<StampAssetList {...callbacks} />)
    expect(screen.getByText('文件夹：示例公司')).toBeInTheDocument()
    rerender(<StampAssetList {...callbacks} showFolders={false} />)
    expect(screen.queryByText('文件夹：示例公司')).not.toBeInTheDocument()
    expect(screen.getByText('示例合同章')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '替换 示例合同章 图片上传区' })).toBeEnabled()
    expect(screen.queryByText(/版本|点击选中|已选中，可|已启用|默认角度 0/)).not.toBeInTheDocument()
  })

  it('keeps selection, paste, drop replacement, editing and deletion actions', () => {
    const callbacks = props()
    render(<StampAssetList {...callbacks} />)
    const row = screen.getByRole('article', { name: '示例合同章 素材卡片' })
    fireEvent.click(row)
    expect(callbacks.onSelect).toHaveBeenCalledWith(asset.id)
    const clipboardData = { items: [] }
    fireEvent.paste(row, { clipboardData })
    expect(callbacks.onPaste).toHaveBeenCalledWith(asset, clipboardData)
    const file = new File(['image'], 'stamp.png', { type: 'image/png' })
    fireEvent.drop(screen.getByRole('button', { name: '替换 示例合同章 图片上传区' }), { dataTransfer: { files: [file] } })
    expect(callbacks.onReplace).toHaveBeenCalledWith(asset, file)
    fireEvent.click(screen.getByRole('button', { name: '编辑 示例合同章' }))
    expect(callbacks.onEdit).toHaveBeenCalledWith(asset)
    fireEvent.click(screen.getByRole('button', { name: '裁剪并设置 示例合同章 默认角度' }))
    expect(callbacks.onImageSettings).toHaveBeenCalledWith(asset)
    fireEvent.click(screen.getByRole('button', { name: '删除 示例合同章' }))
    expect(callbacks.onDelete).toHaveBeenCalledWith(asset)
  })

  it('does not paste or expose management actions to a reader, and locks upload while saving', () => {
    const callbacks = props({ canManage: () => false })
    const { rerender } = render(<StampAssetList {...callbacks} />)
    fireEvent.paste(screen.getByRole('article'), { clipboardData: { items: [] } })
    expect(callbacks.onPaste).not.toHaveBeenCalled()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    rerender(<StampAssetList {...callbacks} canManage={() => true} saving />)
    fireEvent.paste(screen.getByRole('article'), { clipboardData: { items: [] } })
    expect(callbacks.onPaste).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '编辑 示例合同章' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '替换 示例合同章 图片上传区' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('handles replacement paste once when it bubbles through the row', () => {
    const callbacks = props()
    render(<StampAssetList {...callbacks} />)
    const file = new File(['image'], 'stamp.png', { type: 'image/png' })
    fireEvent.paste(screen.getByRole('button', { name: '替换 示例合同章 图片上传区' }), {
      clipboardData: { items: [{ kind: 'file', getAsFile: () => file }] },
    })
    expect(callbacks.onReplace).toHaveBeenCalledExactlyOnceWith(asset, file)
    expect(callbacks.onPaste).not.toHaveBeenCalled()
  })

  it('retains nonzero rotation and missing-image state, and isolates metadata editing', () => {
    const callbacks = props({ assets: [{ ...asset, defaultRotation: 15, enabled: false }] })
    const { rerender } = render(<StampAssetList {...callbacks} showFolders={false} />)
    expect(screen.getByText('默认角度 15°')).toBeInTheDocument()
    expect(screen.getByText('图片已删除')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '上传 示例合同章 图片上传区' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除 示例合同章' })).not.toBeInTheDocument()
    rerender(<StampAssetList {...callbacks} editingAssetId={asset.id} />)
    expect(screen.getByText('编辑表单')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
