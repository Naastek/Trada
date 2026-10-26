import { ScrollArea } from '@trada/ui/scrollArea'
import { useState } from 'react'
import { RotateCw, Save } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { assetImageUrl } from '../api/client'
import type { SealAssetVersion } from '../../shared/types'
import { useAssetImageCrop } from './useAssetImageCrop'

interface Props {
  asset: SealAssetVersion
  onClose: () => void
  onError: (message: string) => void
  onSaved: (previousId: string, asset: SealAssetVersion) => void
  onSavingChange: (saving: boolean) => void
}

/** A mounted dialog owns one asset version's crop and save lifecycle. */
export function AssetImageSettingsDialog({ asset: editingImageAsset, onClose, onError, onSaved, onSavingChange }: Props) {
  const [isSaving, setIsSaving] = useState(false)
  const {
    crop: imageCrop,
    defaultRotation: imageDefaultRotation,
    previewRef: imageCropPreviewRef,
    stopCornerDrag: stopImageCropCornerDrag,
    updateFromPointer: updateImageCropFromPointer,
    ...assetImageCrop
  } = useAssetImageCrop({
    asset: editingImageAsset,
    onClose,
    onError,
    onSaved,
    onSavingChange: (saving) => { setIsSaving(saving); onSavingChange(saving) },
  })
  return (
            <Modal
              className="asset-image-settings-modal"
              closeOnEscape={!isSaving}
              hideCloseButton={isSaving}
              open
              title={editingImageAsset ? `管理图片，${editingImageAsset.name}` : '管理印章图片'}
              onClose={isSaving ? () => undefined : assetImageCrop.close}
            >
              {editingImageAsset ? (
                <ScrollArea as="form" className="asset-image-settings-scroll-area" viewportClassName="asset-image-settings" onSubmit={(event) => {
                    event.preventDefault()
                    void assetImageCrop.save(editingImageAsset)
                  }}>
                  <p className="muted">在图片上拖动裁剪框的四个角，明亮区域会被保留。裁剪会生成新版本，历史归档不受影响。</p>
                  <div className="asset-crop-preview-frame">
                    <div
                      aria-label="裁剪图片区域"
                      className="asset-crop-preview"
                      ref={imageCropPreviewRef}
                      style={{
                        aspectRatio: `${editingImageAsset.widthPx} / ${editingImageAsset.heightPx}`,
                        width: `min(100%, ${Math.min(420, 300 * editingImageAsset.widthPx / editingImageAsset.heightPx)}px)`,
                      }}
                      onPointerCancel={stopImageCropCornerDrag}
                      onPointerMove={updateImageCropFromPointer}
                      onPointerUp={stopImageCropCornerDrag}
                    >
                      <img alt={`${editingImageAsset.name} 裁剪预览`} src={assetImageUrl(editingImageAsset.id)} />
                      <span className="asset-crop-mask asset-crop-mask--top" style={{ height: `${imageCrop.top}%` }} />
                      <span className="asset-crop-mask asset-crop-mask--bottom" style={{ height: `${100 - imageCrop.bottom}%` }} />
                      <span
                        className="asset-crop-mask asset-crop-mask--left"
                        style={{
                          height: `${imageCrop.bottom - imageCrop.top}%`,
                          top: `${imageCrop.top}%`,
                          width: `${imageCrop.left}%`,
                        }}
                      />
                      <span
                        className="asset-crop-mask asset-crop-mask--right"
                        style={{
                          height: `${imageCrop.bottom - imageCrop.top}%`,
                          top: `${imageCrop.top}%`,
                          width: `${100 - imageCrop.right}%`,
                        }}
                      />
                      <div
                        aria-label="裁剪保留区域"
                        className="asset-crop-preview__selection"
                        style={{
                          height: `${imageCrop.bottom - imageCrop.top}%`,
                          left: `${imageCrop.left}%`,
                          top: `${imageCrop.top}%`,
                          width: `${imageCrop.right - imageCrop.left}%`,
                        }}
                      >
                        {([
                          ['top-left', '左上'],
                          ['top-right', '右上'],
                          ['bottom-left', '左下'],
                          ['bottom-right', '右下'],
                        ] as const).map(([corner, label]) => (
                          <button
                            aria-label={`${label}裁剪手柄`}
                            className={`asset-crop-handle asset-crop-handle--${corner}`}
                            key={corner}
                            type="button"
                            onKeyDown={(event) => assetImageCrop.nudgeCorner(event, corner)}
                            onLostPointerCapture={stopImageCropCornerDrag}
                            onPointerDown={(event) => assetImageCrop.startCornerDrag(event, corner)}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                  <div aria-live="polite" className="asset-crop-summary">
                    保留区域 {Math.round(imageCrop.right - imageCrop.left)}% × {Math.round(imageCrop.bottom - imageCrop.top)}%
                  </div>
                  <div className="asset-crop-actions">
                    <Button
                      disabled={isSaving}
                      onClick={() => assetImageCrop.setCrop({ bottom: 100, left: 0, right: 100, top: 0 })}
                    >
                      重置选框
                    </Button>
                    <Button disabled={isSaving || !editingImageAsset.canRestoreCrop} onClick={() => void assetImageCrop.restore(editingImageAsset)}>
                      恢复上次裁剪
                    </Button>
                  </div>
                  {!editingImageAsset.canRestoreCrop ? <p className="muted asset-crop-restore-hint">尚无已保存的裁剪可恢复</p> : null}
                  <label className="asset-rotation-field">
                    <span>用印时默认旋转角度</span>
                    <span className="asset-rotation-field__control">
                      <RotateCw size={14} />
                      <input
                        aria-label="用印时默认旋转角度"
                        max="180"
                        min="-180"
                        step="1"
                        type="number"
                        value={imageDefaultRotation}
                        onChange={(event) => assetImageCrop.setDefaultRotation(Number(event.target.value))}
                      />
                      <span>度</span>
                    </span>
                  </label>
                  <div className="asset-rotation-presets" aria-label="常用旋转角度">
                    {[-90, 0, 90, 180].map((angle) => (
                      <Button disabled={isSaving} key={angle} onClick={() => assetImageCrop.setDefaultRotation(angle)}>
                        {angle}°
                      </Button>
                    ))}
                  </div>
                  <ModalActions align="end">
                    <Button disabled={isSaving} onClick={assetImageCrop.close}>取消</Button>
                    <Button disabled={isSaving} icon={<Save size={14} />} type="submit" variant="primary" loading={isSaving}>保存图片设置</Button>
                  </ModalActions>
                </ScrollArea>
              ) : null}
            </Modal>
  )
}
