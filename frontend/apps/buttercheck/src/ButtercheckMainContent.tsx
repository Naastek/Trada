import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useIdleChunkPreload } from '@trada/ui/chunkPreload'
import { Upload } from 'lucide-react'
import { ScrollArea } from '@trada/ui/scrollArea'
import { DocumentViewportToolbar, EvidenceMarker, type EvidenceTone } from '@trada/ui/evidence'
import { DynamicSummary } from '@trada/ui/dynamicSummary'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, HoldConfirmButton, SegmentedControl } from '@trada/ui/controls'
import { formatDecimal } from '@trada/ui/format'
import { FileInput, SelectField, TextAreaField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { Modal, ModalActions, Page, Panel } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState, StatusBadge, type StatusBadgeTone } from '@trada/ui/states'
import { ApiError, buttercheckApi, protectedBlob, readCachedProtectedBlob, type Batch, type Check, type CheckField, type CheckStatus, type DocumentKind, type Evidence, type Material, type Observation, type SupplementalCheck, type Task } from './api'

const loadAttachmentOverview = () => import('./AttachmentOverview')
const loadRecognitionProgress = () => import('./RecognitionProgress')
const AttachmentOverview = lazy(loadAttachmentOverview)
const RecognitionProgress = lazy(loadRecognitionProgress)

const MAX_PASTED_TEXT_LENGTH = 80_000

export type ButtercheckDialog =
  | null
  | {
      kind: 'upload' | 'restart' | 'associate' | 'preview'
      material?: Material
      source?: { fileId: string; rowId: string; kind: DocumentKind; batchId?: string }
      imageUrl?: string
      imageLabel?: string
      textPreview?: string
      documentPreview?: boolean
      region?: Evidence
      page?: number
      tone?: EvidenceTone
    }

function statusLabel(status: CheckStatus) { return ({ consistent: '一致', conflict: '不一致', missing: '缺少证据', unlinked: '待关联', failed: '处理失败' })[status] }
function statusTone(status: CheckStatus): StatusBadgeTone { return ({ consistent: 'ok', conflict: 'danger', missing: 'warning', unlinked: 'info', failed: 'danger' } as const)[status] }
function evidenceTone(status: CheckStatus): EvidenceTone { return ({ consistent: 'match', conflict: 'conflict', missing: 'warning', unlinked: 'warning', failed: 'conflict' } as const)[status] }
function kindLabel(kind: DocumentKind) { return ({ delivery: '送货单', quarantine: '检验检疫证明', coa: 'COA', customs: '报关单', seals: '铅封照片', driver: '司机信息', other: '待匹配资料' })[kind] }

function EvidenceImage({ evidence, generation, label, tone = 'neutral', onReady, onPreview }: { evidence: Evidence; generation: number; label: string; tone?: EvidenceTone; onReady: (id: string, ready: boolean) => void; onPreview: (evidence: Evidence, label: string, tone?: EvidenceTone) => void }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(() => !readCachedProtectedBlob(evidence.imageUrl, generation))
  const [attempt, setAttempt] = useState(0)
  const onReadyRef = useRef(onReady)
  useEffect(() => { onReadyRef.current = onReady }, [onReady])
  useEffect(() => {
    const readyKey = `${evidence.fileId}:${evidence.id}`
    let active = true
    let objectUrl = ''
    setError('')
    const cached = readCachedProtectedBlob(evidence.imageUrl, generation)
    if (cached) {
      objectUrl = URL.createObjectURL(cached)
      setUrl(objectUrl)
      setLoading(false)
      return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl) }
    }
    setLoading(true)
    onReadyRef.current(readyKey, false)
    void protectedBlob(evidence.imageUrl, generation).then((blob) => { if (!active) return; objectUrl = URL.createObjectURL(blob); setUrl(objectUrl) }).catch((cause: unknown) => { if (active) { setError(cause instanceof ApiError ? cause.message : '截图加载失败'); onReadyRef.current(readyKey, false) } }).finally(() => { if (active) setLoading(false) })
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [attempt, evidence.fileId, evidence.id, evidence.imageUrl, generation])
  if (loading) return <div className="butter-evidence butter-evidence--loading"><LoadingState motif="document" message="正在加载原件截图…" /></div>
  if (error) return <div className="butter-evidence butter-evidence--error"><strong>截图不可用</strong><span>{error}</span><Button onClick={() => setAttempt((current) => current + 1)}>重试加载</Button></div>
  return <figure className="butter-evidence"><EvidenceMarker label={`放大：${label}，第 ${evidence.page} 页`} tone={tone} onActivate={() => onPreview(evidence, label, tone)}><img alt={`${label}，第 ${evidence.page} 页原件截图`} src={url} onError={() => { setError('截图无法显示'); onReady(`${evidence.fileId}:${evidence.id}`, false) }} onLoad={() => onReady(`${evidence.fileId}:${evidence.id}`, true)} /></EvidenceMarker><figcaption>{label}，第 {evidence.page} 页</figcaption></figure>
}

export interface ButtercheckMainContentProps {
  task: Task | null
  batch: Batch | undefined
  checks: Check[]
  hasMaterials: boolean
  backendGenerationValue: number | null
  busy: boolean
  error: string
  dialog: ButtercheckDialog
  previewZoom: number
  files: File[]
  pastedText: string
  evidenceReady: Record<string, boolean>
  currentBackendGeneration: () => number
  onClearError: () => void
  onSetDialog: (dialog: ButtercheckDialog) => void
  onSetPreviewZoom: (zoom: number) => void
  onSetFiles: (files: File[]) => void
  onSetPastedText: (text: string) => void
  onSetBatchId: (id: string) => void
  onEvidenceReady: (id: string, ok: boolean) => void
  onOpenOriginal: (material: Material) => void
  onOpenEvidence: (evidence: Evidence, label: string, tone?: EvidenceTone) => void
  onMutate: (work: () => Promise<{ task: Task }>, message: string, onSuccess?: () => void) => void
  onUploadFiles: (supersedes?: string) => void
  onRestartCheck: () => void
  onCloseSupplement: () => void
}

export function ButtercheckMainContent({
  task,
  batch,
  checks,
  hasMaterials,
  backendGenerationValue,
  busy,
  error,
  dialog,
  previewZoom,
  files,
  pastedText,
  evidenceReady,
  currentBackendGeneration,
  onClearError,
  onSetDialog,
  onSetPreviewZoom,
  onSetFiles,
  onSetPastedText,
  onSetBatchId,
  onEvidenceReady,
  onOpenOriginal,
  onOpenEvidence,
  onMutate,
  onUploadFiles,
  onRestartCheck,
  onCloseSupplement,
}: ButtercheckMainContentProps) {
  const preloadItems = useMemo(
    () => [
      { key: 'attachment-overview', load: loadAttachmentOverview, priority: 0 },
      { key: 'recognition-progress', load: loadRecognitionProgress, priority: 0 },
    ],
    [],
  )
  useIdleChunkPreload({ enabled: true, items: preloadItems })

  function renderUploadFields() {
    return (
      <div className="butter-upload-fields">
        <FileInput accept="application/pdf,image/jpeg,image/png,text/plain,.pdf,.jpg,.jpeg,.png,.txt" files={files} formats={['PDF', 'JPG', 'PNG', 'TXT']} instruction="选择、拖拽或粘贴资料" label="核对资料" multiple placeholder="选择 PDF、图片或文本资料" onFilesSelect={onSetFiles} />
        <TextAreaField
          label="粘贴文字信息"
          rows={5}
          value={pastedText}
          error={pastedText.length > MAX_PASTED_TEXT_LENGTH ? `粘贴文字不能超过 ${formatDecimal(MAX_PASTED_TEXT_LENGTH, { scale: 0 })} 个字符。` : undefined}
          onChange={onSetPastedText}
          placeholder="可粘贴司机、车牌或其它随车文字信息"
        />
      </div>
    )
  }

  const previewUrl = dialog?.kind === 'preview' && dialog.documentPreview && dialog.imageUrl && dialog.page && !dialog.imageUrl.includes('#')
    ? `${dialog.imageUrl}#page=${dialog.page}`
    : dialog?.imageUrl
  const regionToneClass = dialog?.tone && dialog.tone !== 'neutral' ? ` butter-page-preview__region--${dialog.tone}` : ''

  return (
    <>
      <Page title="为了黄油！" action={hasMaterials ? <PageActions><Button disabled={busy} icon={<Upload size={15} />} onClick={() => onSetDialog({ kind: 'upload' })}>补充资料</Button><Button disabled={busy} variant="danger-subtle" onClick={() => { onClearError(); onSetDialog({ kind: 'restart' }) }}>重新开始</Button></PageActions> : undefined}>
          {error && dialog?.kind !== 'restart' ? <ErrorState message={error} action={<Button onClick={onClearError}>关闭</Button>} /> : null}
          {task ? (
            <Suspense fallback={null}>
              <RecognitionProgress key={task.id} task={task} onInspectFailed={() => { const failedAnchor = document.querySelector<HTMLElement>('.butter-attachment-table'); failedAnchor?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }} />
            </Suspense>
          ) : null}
          {task && hasMaterials && backendGenerationValue ? (
            <Suspense fallback={<LoadingState variant="page" motif="document" message="正在加载核对明细…" />}>
              <AttachmentOverview task={task} busy={busy} onOpen={onOpenOriginal} onRetry={(material) => onMutate(() => buttercheckApi.retry(task.id, task.revision, material.id, backendGenerationValue), '已重新开始处理资料')} onOpenEvidence={onOpenEvidence} />
              <Checks task={task} batch={batch} checks={checks} generation={backendGenerationValue} evidenceReady={evidenceReady} ready={onEvidenceReady} preview={onOpenEvidence} associate={(source) => onSetDialog({ kind: 'associate', source })} busy={busy} setBatch={onSetBatchId} />
            </Suspense>
          ) : (
            <Panel title="上传核对资料">
              {renderUploadFields()}
              <PageActions>
                <Button disabled={(!files.length && !pastedText.trim()) || busy} variant="primary" loading={busy} onClick={() => onUploadFiles()}>上传并识别</Button>
              </PageActions>
            </Panel>
          )}
      </Page>
      <Modal className="butter-preview-modal" mobilePresentation="sheet" title={dialog?.kind === 'preview' ? (dialog.imageLabel || '原件截图') : '原件截图'} open={dialog?.kind === 'preview'} onClose={() => onSetDialog(null)}>
        {dialog?.kind === 'preview' ? (
          dialog.textPreview !== undefined ? (
            <ScrollArea viewportClassName="trada-pre-viewport"><pre className="butter-original-value">{dialog.textPreview}</pre></ScrollArea>
          ) : dialog.documentPreview ? (
            <iframe className="butter-original-frame" title={dialog.imageLabel || '原件'} src={previewUrl} />
          ) : (
            <>
              <DocumentViewportToolbar
                enableShortcuts
                page={dialog.page ?? 1}
                pageCount={1}
                zoom={previewZoom}
                onFitWidth={() => onSetPreviewZoom(1)}
                onZoomChange={onSetPreviewZoom}
              />
              <ScrollArea className="butter-page-preview-scroll-area" viewportClassName="butter-page-preview">
                <div className="butter-page-preview__canvas" style={previewZoom !== 1 ? { width: `${previewZoom * 100}%` } : undefined}>
                  <img alt={dialog.imageLabel || '原件截图'} src={dialog.imageUrl} style={previewZoom !== 1 ? { width: '100%', maxWidth: 'none' } : undefined} />
                  {dialog.region ? (
                    <span
                      aria-label="对应位置"
                      className={`butter-page-preview__region${regionToneClass}`}
                      style={{
                        left: `${dialog.region.x / dialog.region.pageWidth * 100}%`,
                        top: `${dialog.region.y / dialog.region.pageHeight * 100}%`,
                        width: `${dialog.region.width / dialog.region.pageWidth * 100}%`,
                        height: `${dialog.region.height / dialog.region.pageHeight * 100}%`,
                      }}
                    />
                  ) : null}
                </div>
              </ScrollArea>
            </>
          )
        ) : null}
      </Modal>
      <Modal title="重新开始核对" open={dialog?.kind === 'restart'} onClose={() => onSetDialog(null)}>
        <p>将清除本次所有附件和核对结果，且无法恢复。</p>
        {error ? <ErrorState message={error} /> : null}
        <ModalActions>
          <Button disabled={busy} onClick={() => onSetDialog(null)}>取消</Button>
          <HoldConfirmButton disabled={busy} variant="danger" loading={busy} onConfirm={onRestartCheck}>清除并重新开始</HoldConfirmButton>
        </ModalActions>
      </Modal>
      <Modal mobilePresentation="sheet" title="补充核对资料" open={dialog?.kind === 'upload'} onClose={onCloseSupplement}>
        {renderUploadFields()}
        <ModalActions>
          <Button disabled={busy} onClick={onCloseSupplement}>取消</Button>
          <Button disabled={(!files.length && !pastedText.trim()) || busy} variant="primary" loading={busy} onClick={() => onUploadFiles()}>上传并识别</Button>
        </ModalActions>
      </Modal>
      {task ? (
        <Association
          open={dialog?.kind === 'associate' && Boolean(dialog.source)}
          task={task}
          source={dialog?.kind === 'associate' ? dialog.source : undefined}
          busy={busy}
          close={() => onSetDialog(null)}
          submit={(nextBatch, candidate) => onMutate(() => buttercheckApi.associate(task.id, task.revision, nextBatch, candidate.kind, candidate.fileId, candidate.rowId, currentBackendGeneration()), '资料关联已保存，正在重新核对')}
        />
      ) : null}
    </>
  )
}

function batchLabel(batch: Batch, abnormalCount = 0): string {
  return `${batch.number} / ${batch.date || '日期待识别'}${abnormalCount ? `，${abnormalCount} 项异常` : ''}`
}

function Checks({ task, batch, checks, generation, evidenceReady, ready, preview, associate, busy, setBatch }: { task: Task; batch?: Batch; checks: Check[]; generation: number; evidenceReady: Record<string, boolean>; ready: (id: string, ok: boolean) => void; preview: (evidence: Evidence, label: string, tone?: EvidenceTone) => void; associate: (source: { fileId: string; rowId: string; kind: DocumentKind; batchId?: string }) => void; busy: boolean; setBatch: (id: string) => void }) {
  const [scope, setScope] = useState<'all' | 'abnormal'>('all')
  const [activeAbnormalIndex, setActiveAbnormalIndex] = useState(0)
  const abnormalRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const orderedChecks = [...checks].sort((left, right) => Number(left.status === 'consistent') - Number(right.status === 'consistent'))
  const driverChecks = [...(task.driverChecks ?? [])].sort((left, right) => Number(left.status === 'consistent') - Number(right.status === 'consistent'))
  if (!batch && !driverChecks.length) return <Panel title="核对情况"><EmptyState title="尚未识别出有效批次" message="请先上传送货单并等待资料处理完成。" /></Panel>
  const allChecks = [...orderedChecks, ...driverChecks]
  const abnormalChecks = allChecks.filter((check) => check.status !== 'consistent')
  const visibleBatchChecks = scope === 'abnormal' ? orderedChecks.filter((check) => check.status !== 'consistent') : orderedChecks
  const visibleDriverChecks = scope === 'abnormal' ? driverChecks.filter((check) => check.status !== 'consistent') : driverChecks
  function jumpAbnormal(step: -1 | 1) {
    if (!abnormalChecks.length) return
    const nextIndex = (activeAbnormalIndex + step + abnormalChecks.length) % abnormalChecks.length
    setActiveAbnormalIndex(nextIndex)
    const target = abnormalChecks[nextIndex]
    const node = target ? abnormalRefs.current[target.id] : null
    node?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }
  const renderCheck = (check: Check | SupplementalCheck, isDriver = false) => {
    const tone = evidenceTone(check.status)
    return (
      <div key={check.id} ref={(node) => { if (check.status !== 'consistent') abnormalRefs.current[check.id] = node }}>
        <Panel
          title={check.label}
          hint={<StatusBadge indicator="icon" tone={statusTone(check.status)}>{isDriver ? `本次配送，${statusLabel(check.status)}` : statusLabel(check.status)}</StatusBadge>}
        >
          <p className="butter-check-message">{check.message}</p>
          <div className="butter-sources">
            {check.sources.map((source, index) => (
              <article className="butter-source" key={source.evidence ? `${source.fileId}-${source.evidence.id}` : `${source.fileId}-${source.label}-${source.raw}-${index}`}>
                <div className="butter-source__details">
                  <strong>{source.label}</strong>
                  <span>{source.evidence ? (isDriver ? '原件原值' : '原值') : '文字原文'}：{source.raw || '—'}</span>
                  {source.raw !== source.value ? <span>当前识别值：{source.value || '—'}</span> : null}
                </div>
                {source.evidence ? (
                  <EvidenceImage evidence={source.evidence} generation={generation} label={`${check.label}，${source.label}`} tone={tone} onReady={ready} onPreview={preview} />
                ) : (
                  <p className="butter-original-value">文字资料，无原件截图。</p>
                )}
              </article>
            ))}
          </div>
          {!isDriver && check.status === 'unlinked' && batch ? (
            <UnlinkedCandidates batch={batch} busy={busy} check={check} generation={generation} evidenceReady={evidenceReady} preview={preview} ready={ready} task={task} associate={associate} />
          ) : null}
        </Panel>
      </div>
    )
  }
  return (
    <>
      {batch ? (
        <Panel title="核对情况">
          <div className="butter-checks-bar">
            <ChoiceSelectControl label="当前批次" selectedValues={[batch.id]} onSelectedValuesChange={(values) => setBatch(values[0] ?? batch.id)} options={task.batches.map((item) => ({ value: item.id, label: batchLabel(item, task.checks.filter((check) => check.batchId === item.id && check.status !== 'consistent').length) }))} sortOptions={false} />
            <div className="butter-checks-bar__controls">
              <SegmentedControl
                ariaLabel="核对结果筛选"
                mode="group"
                options={[
                  { value: 'all', label: '全部核对项' },
                  { value: 'abnormal', label: '仅看异常项' },
                ]}
                value={scope}
                onChange={setScope}
              />
              {abnormalChecks.length > 0 ? (
                <>
                  <Button onClick={() => jumpAbnormal(-1)}>上一处异常</Button>
                  <Button onClick={() => jumpAbnormal(1)}>下一处异常</Button>
                </>
              ) : null}
            </div>
          </div>
          <DynamicSummary
            preferenceKey="buttercheck.checks.summary"
            items={[
              { id: 'total', label: '核对项', value: `${allChecks.length} 项` },
              { id: 'abnormal', label: '异常项', value: `${abnormalChecks.length} 项`, severity: abnormalChecks.length > 0 ? 'critical' : 'normal' },
              { id: 'consistent', label: '一致项', value: `${allChecks.length - abnormalChecks.length} 项`, severity: 'normal' },
            ]}
          />
        </Panel>
      ) : (
        <Panel title="核对情况">
          <p className="butter-check-message">尚未识别送货单批次，先显示本次配送信息。</p>
        </Panel>
      )}
      {visibleBatchChecks.filter((check) => check.status !== 'consistent').map((check) => renderCheck(check, false))}
      {visibleDriverChecks.map((check) => renderCheck(check, true))}
      {visibleBatchChecks.filter((check) => check.status === 'consistent').map((check) => renderCheck(check, false))}
    </>
  )
}

function observationFor(material: Material | undefined, field: CheckField, rowId?: string): Observation | undefined {
  const row = rowId ? material?.rows.find((item) => item.id === rowId) : undefined
  return row?.[field] ?? material?.observations.find((item) => item.field === field)
}

function UnlinkedCandidates({ task, batch, check, generation, evidenceReady, ready, preview, associate, busy }: { task: Task; batch: Batch; check: Check | SupplementalCheck; generation: number; evidenceReady: Record<string, boolean>; ready: (id: string, ok: boolean) => void; preview: (evidence: Evidence, label: string, tone?: EvidenceTone) => void; associate: (source: { fileId: string; rowId: string; kind: DocumentKind; batchId?: string }) => void; busy: boolean }) {
  if (!batch.candidates.length) return null
  const deliveryFileId = batch.id.slice(0, batch.id.indexOf(':'))
  const delivery = task.materials.find((material) => material.id === deliveryFileId && material.kind === 'delivery' && material.status === 'ready' && !material.ignoredReason)
  const deliveryRowId = batch.rowIds[0]
  const deliveryBatch = observationFor(delivery, 'batch', deliveryRowId)
  const deliveryDate = observationFor(delivery, 'date', deliveryRowId)
  return <div className="butter-candidates"><strong>候选资料关联</strong>{batch.candidates.map((candidate) => {
    const material = task.materials.find((item) => item.id === candidate.fileId)
    const candidateBatch = observationFor(material, 'batch', candidate.rowId)
    const candidateDate = observationFor(material, 'date', candidate.rowId)
    const evidence = observationFor(material, check.field, candidate.rowId)
    const evidenceKey = evidence ? `${evidence.evidence.fileId}:${evidence.evidence.id}` : ''
    const screenshotReady = Boolean(evidence && evidenceReady[evidenceKey])
    const label = `候选资料：${material?.name || '当前资料'}，${check.label}`
    return <article className="butter-candidate" key={`${candidate.fileId}-${candidate.rowId}`}><strong>{kindLabel(candidate.kind)}：{material?.name || '当前资料'}</strong><div className="butter-candidate-values"><span>送货单批次：{deliveryBatch?.raw || '未识别'}</span><span>送货单生产日期：{deliveryDate?.raw || '未识别'}</span><span>候选批次：原值 {candidateBatch?.raw || '未识别'}{candidateBatch && candidateBatch.raw !== candidateBatch.value ? `；当前识别值 ${candidateBatch.value || '未识别'}` : ''}</span><span>候选生产日期：原值 {candidateDate?.raw || '未识别'}{candidateDate && candidateDate.raw !== candidateDate.value ? `；当前识别值 ${candidateDate.value || '未识别'}` : ''}</span></div>{evidence ? <EvidenceImage key={`${task.revision}:${evidenceKey}`} evidence={evidence.evidence} generation={generation} label={label} tone="warning" onReady={ready} onPreview={preview} /> : <p className="butter-check-warning">候选资料没有可用的对应截图，暂不能关联。</p>}{evidence && !screenshotReady ? <p className="butter-check-warning">候选截图加载完成后才能关联。</p> : null}<Button disabled={busy || !screenshotReady} onClick={() => associate({ ...candidate, batchId: batch.id })}>关联此资料</Button></article>
  })}</div>
}
function Association({ open, task, source, busy, close, submit }: { open: boolean; task: Task; source?: { fileId: string; rowId: string; kind: DocumentKind; batchId?: string }; busy: boolean; close: () => void; submit: (batchId: string, candidate: { fileId: string; rowId: string; kind: DocumentKind }) => void }) { const [batchId, setBatchId] = useState(source?.batchId ?? task.batches[0]?.id ?? ''); useEffect(() => { setBatchId(source?.batchId ?? task.batches[0]?.id ?? '') }, [source?.batchId, task.batches]); return <Modal mobilePresentation="sheet" title="确认资料关联" open={open} onClose={close}><p>人工关联不会消除原件中的号码冲突，保存后会重新计算核对结果。</p><SelectField label="关联批次" value={batchId} onChange={setBatchId} options={task.batches.map((batch) => ({ value: batch.id, label: batchLabel(batch) }))} sortOptions={false} /><ModalActions><Button onClick={close}>取消</Button><Button disabled={busy || !batchId || !source} variant="primary" onClick={() => { if (source) submit(batchId, source) }} loading={busy}>确认关联</Button></ModalActions></Modal> }
