import { ClipboardPaste, Upload } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import type { ClipboardEvent, DragEvent, KeyboardEvent } from 'react'

type ImageUploadFieldProps = {
  label: string
  fileName?: string
  onFile: (file: File) => void | Promise<void>
  onReject?: (message: string) => void
}

function imageFileFromClipboard(event: ClipboardEvent<HTMLDivElement>): File | null {
  const item = [...event.clipboardData.items].find(
    (candidate) => candidate.kind === 'file' && candidate.type.startsWith('image/'),
  )
  const file = item?.getAsFile()

  if (!file) {
    return null
  }

  if (file.name) {
    return file
  }

  const extension = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
  return new File([file], `粘贴的图片.${extension}`, { type: file.type })
}

export function ImageUploadField({ label, fileName, onFile, onReject }: ImageUploadFieldProps) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)

  function acceptFile(file: File | null | undefined) {
    if (!file) {
      return
    }

    if (!file.type.startsWith('image/')) {
      onReject?.('请上传图片文件。')
      return
    }

    void onFile(file)
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragging(false)
    acceptFile(event.dataTransfer.files[0])
  }

  function handlePaste(event: ClipboardEvent<HTMLDivElement>) {
    const file = imageFileFromClipboard(event)

    if (!file) {
      onReject?.('剪贴板中没有可上传的图片。')
      return
    }

    event.preventDefault()
    acceptFile(file)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return
    }

    event.preventDefault()
    inputRef.current?.click()
  }

  return (
    <div className="field image-upload-field">
      <span>{label}</span>
      <div
        aria-describedby={`${inputId}-hint`}
        aria-label={`${label}上传区`}
        className={dragging ? 'image-upload-dropzone image-upload-dropzone--dragging' : 'image-upload-dropzone'}
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onDragEnter={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDragging(false)
          }
        }}
        onDragOver={(event) => event.preventDefault()}
        onDrop={handleDrop}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
      >
        <Upload aria-hidden="true" size={20} />
        <div>
          <strong>{fileName || '拖拽图片到这里，或点击选择'}</strong>
          <small id={`${inputId}-hint`}>
            <ClipboardPaste aria-hidden="true" size={13} />
            聚焦此框后也可直接粘贴图片
          </small>
        </div>
      </div>
      <input
        ref={inputRef}
        accept="image/*"
        aria-hidden="true"
        className="image-upload-input"
        id={inputId}
        tabIndex={-1}
        type="file"
        onChange={(event) => {
          acceptFile(event.target.files?.[0])
          event.target.value = ''
        }}
      />
    </div>
  )
}
