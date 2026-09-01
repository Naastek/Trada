import { useRef, useState } from 'react'
import { requestJson } from '../api/client'

export type ImportRowError = {
  rowNumber: number
  message: string
  sheetName?: string
  sourceWarehouseValue?: string
}

export type XlsxImportPreview<Summary> = {
  summary: Summary
  errors: ImportRowError[]
  confirmationToken?: string
}

type BoundPreview<Summary> = {
  file: File
  requestId: number
  preview: XlsxImportPreview<Summary>
}

export function useXlsxImport<Summary extends { errorRows: number }>({
  previewEndpoint,
  confirmEndpoint,
  previewErrorFallback,
  confirmErrorFallback,
  onMessage,
}: {
  previewEndpoint: () => string
  confirmEndpoint: () => string
  previewErrorFallback: string
  confirmErrorFallback: string
  onMessage: (message: string) => void
}) {
  const [file, setFile] = useState<File | null>(null)
  const [boundPreview, setBoundPreview] = useState<BoundPreview<Summary> | null>(null)
  const [busy, setBusy] = useState(false)
  const selectedFileRef = useRef<File | null>(null)
  const previewRequestIdRef = useRef(0)
  const preview = boundPreview?.file === file ? boundPreview.preview : null

  function formData(sourceFile: File) {
    const body = new FormData()
    body.append('file', sourceFile)
    return body
  }

  function selectFile(next: File | null) {
    selectedFileRef.current = next
    previewRequestIdRef.current += 1
    setFile(next)
    setBoundPreview(null)
    setBusy(false)
  }

  function reset() {
    selectedFileRef.current = null
    previewRequestIdRef.current += 1
    setFile(null)
    setBoundPreview(null)
    setBusy(false)
  }

  async function runPreview(event?: React.FormEvent) {
    event?.preventDefault()
    const previewFile = file
    if (!previewFile) return
    const requestId = previewRequestIdRef.current + 1
    previewRequestIdRef.current = requestId
    onMessage('')
    setBusy(true)
    setBoundPreview(null)
    try {
      const nextPreview = await requestJson<XlsxImportPreview<Summary>>(previewEndpoint(), {
        method: 'POST',
        body: formData(previewFile),
      })
      if (selectedFileRef.current === previewFile && previewRequestIdRef.current === requestId) {
        setBoundPreview({ file: previewFile, requestId, preview: nextPreview })
      }
    } catch (error) {
      if (selectedFileRef.current === previewFile && previewRequestIdRef.current === requestId) {
        onMessage(error instanceof Error ? error.message : previewErrorFallback)
      }
    } finally {
      if (selectedFileRef.current === previewFile && previewRequestIdRef.current === requestId) {
        setBusy(false)
      }
    }
  }

  async function runConfirm<Result>(): Promise<Result | null> {
    if (!file || !boundPreview || boundPreview.file !== file || boundPreview.preview.summary.errorRows > 0) return null
    onMessage('')
    setBusy(true)
    try {
      const init: RequestInit = { method: 'POST', body: formData(file) }
      if (boundPreview.preview.confirmationToken) {
        init.headers = { 'X-Import-Preview-Token': boundPreview.preview.confirmationToken }
      }
      return await requestJson<Result>(confirmEndpoint(), init)
    } catch (error) {
      setBoundPreview(null)
      onMessage(error instanceof Error ? error.message : confirmErrorFallback)
      return null
    } finally {
      setBusy(false)
    }
  }

  return { file, preview, busy, selectFile, reset, runPreview, runConfirm }
}
