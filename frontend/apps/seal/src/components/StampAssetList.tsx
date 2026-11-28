import type { ReactNode } from 'react'
import { Crop, Pencil, Trash2, Upload } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { FileInput } from '@trada/ui/form'
import { EmptyState } from '@trada/ui/states'
import type { SealAssetFolder, SealAssetVersion } from '../../shared/types'
import { assetImageUrl } from '../api/client'
import { assetFolderLabel } from '../appPresentation'

interface StampAssetListProps {
  assets: SealAssetVersion[]
  folders: SealAssetFolder[]
  showFolders: boolean
  selectedAssetId: string
  editingAssetId: string
  saving: boolean
  canManage: (asset: SealAssetVersion) => boolean
  renderEditor: (asset: SealAssetVersion) => ReactNode
  onSelect: (assetId: string) => void
  onPaste: (asset: SealAssetVersion, clipboardData: DataTransfer) => boolean
  onEdit: (asset: SealAssetVersion) => void
  onImageSettings: (asset: SealAssetVersion) => void
  onReplace: (asset: SealAssetVersion, file: File | undefined) => void
  onDelete: (asset: SealAssetVersion) => void
  onReject: (message: string) => void
}

export function StampAssetList({ assets, folders, showFolders, selectedAssetId, editingAssetId, saving, canManage, renderEditor, onSelect, onPaste, onEdit, onImageSettings, onReplace, onDelete, onReject }: StampAssetListProps) {
  return <div className="asset-list">
    {assets.length === 0 ? <EmptyState className="asset-list-empty" title={null} message="当前文件夹暂无印章。" /> : null}
    {assets.map((asset) => {
      const editing = editingAssetId === asset.id
      const manageable = canManage(asset)
      return <article
        aria-label={`${asset.name} 素材卡片`}
        className={['asset-card', !asset.enabled ? 'asset-card--disabled' : '', selectedAssetId === asset.id ? 'asset-card--selected' : '', editing ? 'asset-card--editing' : ''].filter(Boolean).join(' ')}
        key={asset.id}
        tabIndex={0}
        onClick={() => onSelect(asset.id)}
        onFocus={() => onSelect(asset.id)}
        onPaste={(event) => {
          if (event.defaultPrevented || saving || !manageable) return
          if (onPaste(asset, event.clipboardData)) event.preventDefault()
        }}
      >
        {asset.enabled ? <img alt={asset.name} src={assetImageUrl(asset.id)} /> : <div aria-label={`${asset.name} 图片已删除`} className="asset-card__image-empty"><Upload size={18} aria-hidden="true" /></div>}
        <div className="asset-card__body">
          {editing ? renderEditor(asset) : <>
            <strong>{asset.name}</strong>
            {showFolders || asset.defaultRotation !== 0 || !asset.enabled ? <div className="asset-card__meta">
              {showFolders ? <span className="asset-card__folder">文件夹：{assetFolderLabel(asset, folders)}</span> : null}
              {asset.defaultRotation !== 0 ? <span>默认角度 {asset.defaultRotation}°</span> : null}
              {!asset.enabled ? <span>图片已删除</span> : null}
            </div> : null}
          </>}
        </div>
        {!editing ? <div className="asset-card__actions">
          {manageable ? <>
            <Button aria-label={`编辑 ${asset.name}`} disabled={saving} icon={<Pencil size={13} aria-hidden="true" />} onClick={() => onEdit(asset)}>编辑</Button>
            <Button aria-label={`裁剪并设置 ${asset.name} 默认角度`} disabled={saving || !asset.enabled} icon={<Crop size={13} aria-hidden="true" />} onClick={() => onImageSettings(asset)}>裁剪与角度</Button>
            <FileInput
              accept="image/png,image/jpeg"
              buttonLabel={asset.enabled ? '替换图片' : '上传图片'}
              className="asset-replacement-file-input"
              disabled={saving}
              label={asset.enabled ? `替换 ${asset.name} 图片` : `上传 ${asset.name} 图片`}
              placeholder=""
              onFileSelect={(file) => onReplace(asset, file ?? undefined)}
              onReject={onReject}
            />
            {asset.enabled ? <Button aria-label={`删除 ${asset.name}`} disabled={saving} icon={<Trash2 size={13} aria-hidden="true" />} variant="danger-subtle" onClick={() => onDelete(asset)}>删除</Button> : null}
          </> : <span className="asset-card__locked">仅管理员可管理</span>}
        </div> : null}
      </article>
    })}
  </div>
}
