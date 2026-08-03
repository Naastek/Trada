import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const MAX_PREVIEW_BYTES = 20 * 1024 * 1024
const MAX_PENDING_RENDER_JOBS = 4
let renderQueue: Promise<void> = Promise.resolve()
let pendingRenderJobs = 0

export class PdfPreviewError extends Error {
  constructor(message = 'PDF 高清预览生成失败，请稍后重试。') {
    super(message)
    this.name = 'PdfPreviewError'
  }
}

async function renderPdfPage(source: Buffer | string, pageNumber: number) {
  const directory = await mkdtemp(join(tmpdir(), 'expenses-pdf-preview-'))
  const sourcePath = typeof source === 'string' ? source : join(directory, 'source.pdf')
  const outputRoot = join(directory, 'page')
  const outputPath = `${outputRoot}.png`
  try {
    if (typeof source !== 'string') await writeFile(sourcePath, source)
    await execFileAsync('pdftoppm', [
      '-f', String(pageNumber),
      '-l', String(pageNumber),
      '-singlefile',
      '-png',
      '-cropbox',
      '-scale-to', '2400',
      sourcePath,
      outputRoot,
    ], { timeout: 30_000, maxBuffer: 1024 * 1024 })
    const preview = await readFile(outputPath)
    if (preview.length === 0 || preview.length > MAX_PREVIEW_BYTES) throw new PdfPreviewError()
    return preview
  } catch (error) {
    if (error instanceof PdfPreviewError) throw error
    throw new PdfPreviewError()
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function renderPdfPageWithPoppler(source: Buffer | string, pageNumber = 1) {
  if (pendingRenderJobs >= MAX_PENDING_RENDER_JOBS) throw new PdfPreviewError('PDF 高清预览正在处理其他文件，请稍后重试。')
  pendingRenderJobs += 1
  const queued = renderQueue.then(() => renderPdfPage(source, pageNumber))
  renderQueue = queued.then(() => undefined, () => undefined)
  try {
    return await queued
  } finally {
    pendingRenderJobs -= 1
  }
}

export function renderPdfFirstPage(sourcePath: string) {
  return renderPdfPageWithPoppler(sourcePath, 1)
}
