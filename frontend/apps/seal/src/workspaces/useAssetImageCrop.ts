import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

import { requestErrorMessage, restoreAssetImageCrop, updateAssetImageSettings } from '../api/client'
import type { SealAssetVersion } from '../../shared/types'

type CropCorner = 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right'

interface CropSelection { bottom: number; left: number; right: number; top: number }

const FULL_IMAGE_CROP: CropSelection = { bottom: 100, left: 0, right: 100, top: 0 }
const MIN_CROP_SIZE_PERCENT = 5

function resizeCropSelection(current: CropSelection, corner: CropCorner, x: number, y: number): CropSelection {
  const clamp = (value: number) => Math.max(0, Math.min(100, Math.round(value * 100) / 100))
  const next = { ...current }
  const horizontal = clamp(x)
  const vertical = clamp(y)
  if (corner.endsWith('left')) next.left = Math.min(horizontal, current.right - MIN_CROP_SIZE_PERCENT)
  if (corner.endsWith('right')) next.right = Math.max(horizontal, current.left + MIN_CROP_SIZE_PERCENT)
  if (corner.startsWith('top')) next.top = Math.min(vertical, current.bottom - MIN_CROP_SIZE_PERCENT)
  if (corner.startsWith('bottom')) next.bottom = Math.max(vertical, current.top + MIN_CROP_SIZE_PERCENT)
  return next
}

interface Options {
  asset: SealAssetVersion
  onClose: () => void
  onError: (message: string) => void
  onSaved: (previousId: string, asset: SealAssetVersion) => void
  onSavingChange: (saving: boolean) => void
}

export function useAssetImageCrop({ asset, onClose, onError, onSaved, onSavingChange }: Options) {
  const [crop, setCrop] = useState<CropSelection>(FULL_IMAGE_CROP)
  const [defaultRotation, setDefaultRotation] = useState(asset.defaultRotation)
  const previewRef = useRef<HTMLDivElement>(null)
  const activeDragRef = useRef<{ corner: CropCorner; pointerId: number } | null>(null)

  function close() {
    activeDragRef.current = null
    onClose()
  }

  function updateFromPointer(event: PointerEvent<HTMLDivElement>) {
    const active = activeDragRef.current
    const preview = previewRef.current
    if (!active || active.pointerId !== event.pointerId || !preview) return
    const bounds = preview.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0) return
    setCrop((current) => resizeCropSelection(current, active.corner, ((event.clientX - bounds.left) / bounds.width) * 100, ((event.clientY - bounds.top) / bounds.height) * 100))
  }

  function startCornerDrag(event: PointerEvent<HTMLButtonElement>, corner: CropCorner) {
    event.preventDefault()
    activeDragRef.current = { corner, pointerId: event.pointerId }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  function stopCornerDrag(event: PointerEvent<HTMLElement>) {
    if (activeDragRef.current?.pointerId !== event.pointerId) return
    activeDragRef.current = null
    const target = event.target
    if (target instanceof Element && 'releasePointerCapture' in target) {
      const pointerTarget = target as Element & { hasPointerCapture?: (pointerId: number) => boolean; releasePointerCapture: (pointerId: number) => void }
      if (pointerTarget.hasPointerCapture?.(event.pointerId)) pointerTarget.releasePointerCapture(event.pointerId)
    }
  }

  function nudgeCorner(event: KeyboardEvent<HTMLButtonElement>, corner: CropCorner) {
    if (!['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp'].includes(event.key)) return
    event.preventDefault()
    const delta = event.shiftKey ? 5 : 1
    setCrop((current) => resizeCropSelection(current, corner, (corner.endsWith('left') ? current.left : current.right) + (event.key === 'ArrowLeft' ? -delta : event.key === 'ArrowRight' ? delta : 0), (corner.startsWith('top') ? current.top : current.bottom) + (event.key === 'ArrowUp' ? -delta : event.key === 'ArrowDown' ? delta : 0)))
  }

  async function save(asset: SealAssetVersion) {
    onSavingChange(true)
    onError('')
    try {
      const { bottom, left, right, top } = crop
      const response = await updateAssetImageSettings(asset.id, { crop: left > 0 || right < 100 || top > 0 || bottom < 100 ? { xRatio: left / 100, yRatio: top / 100, widthRatio: (right - left) / 100, heightRatio: (bottom - top) / 100 } : undefined, defaultRotation })
      onSaved(asset.id, response.asset)
      close()
    } catch (error) {
      onError(requestErrorMessage(error, '印章图片设置保存失败'))
    } finally { onSavingChange(false) }
  }

  async function restore(asset: SealAssetVersion) {
    onSavingChange(true)
    onError('')
    try {
      const response = await restoreAssetImageCrop(asset.id)
      onSaved(asset.id, response.asset)
      close()
    } catch (error) {
      onError(requestErrorMessage(error, '裁剪前图片恢复失败'))
    } finally { onSavingChange(false) }
  }

  return { close, crop, defaultRotation, nudgeCorner, previewRef, restore, save, setCrop, setDefaultRotation, startCornerDrag, stopCornerDrag, updateFromPointer }
}
