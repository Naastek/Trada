import { useState } from 'react'
import { requestJson } from '../api/client'

export type ImportRowError = { rowNumber: number; message: string }

export type XlsxImportPreview<Summary> = {
  summary: Summary
  errors: ImportRowError[]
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
  const [preview, setPreview] = useState<XlsxImportPreview<Summary> | null>(null)
  const [busy, setBusy] = useState(false)

  function formData() {
    const body = new FormData()
    if (file) body.append('file', file)
    return body
  }

  function selectFile(next: File | null) {
    setFile(next)
    setPreview(null)
  }

  function reset() {
    setFile(null)
    setPreview(null)
  }

  async function runPreview(event?: React.FormEvent) {
    event?.preventDefault()
    if (!file) return
    onMessage('')
    setBusy(true)
    setPreview(null)
    try {
      setPreview(await requestJson<XlsxImportPreview<Summary>>(previewEndpoint(), { method: 'POST', body: formData() }))
    } catch (error) {
      onMessage(error instanceof Error ? error.message : previewErrorFallback)
    } finally {
      setBusy(false)
    }
  }

  async function runConfirm<Result>(): Promise<Result | null> {
    if (!file || !preview || preview.summary.errorRows > 0) return null
    onMessage('')
    setBusy(true)
    try {
      return await requestJson<Result>(confirmEndpoint(), { method: 'POST', body: formData() })
    } catch (error) {
      onMessage(error instanceof Error ? error.message : confirmErrorFallback)
      return null
    } finally {
      setBusy(false)
    }
  }

  return { file, preview, busy, selectFile, reset, runPreview, runConfirm }
}
