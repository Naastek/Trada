import { Button, CopyButton } from '@trada/ui/controls'
import { FileInput,SelectField,TextAreaControl } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState,LoadingState } from '@trada/ui/states'
import { HelpTip } from '@trada/ui/surfaces'
import { Archive,CheckCircle2,CircleX,FileText,PanelLeft,PenLine,Save,Stamp,Trash2 } from 'lucide-react'
import { useState, type Dispatch, type DragEvent, type SetStateAction } from 'react'
import type { FeishuBatchWorkbench,SealAssetKind,SealAssetVersion,SealCaseRecord,SealLayer } from '../../shared/types'
import { type LocalDraftFiles } from '../appHelpers'
import { selectPreferredAsset } from '../appPresentation'
import { FeishuBatchAttachmentSelector } from '../components/FeishuBatchAttachmentSelector'
import { PdfWorkspace,type PdfWorkspaceDropInput,type PdfWorkspaceDropTool } from '../components/PdfWorkspace'
import { TaskAttachmentNames } from '../components/TaskAttachmentNames'
import { type PageSizeMillimeters } from '../layerGeometry'

type WorkbenchViewProps = {
  activeCase: SealCaseRecord | null
  activeFeishuBatch: FeishuBatchWorkbench | null
  layersDirty: boolean
  isSaving: boolean
  switchFeishuBatchAttachment: (caseId: string) => Promise<void>
  paperGeometryReady: boolean
  pageSizes: PageSizeMillimeters[]
  activePreviewPageIndex: number
  activeSourceFileName: string
  canCreateCases: boolean
  localDraftFiles: LocalDraftFiles
  previewSourceFile: (file: File | undefined) => Promise<void>
  setError: Dispatch<SetStateAction<string>>
  deleteCurrentUpload: (endpoint: "approval-proof" | "source-file") => Promise<void>
  paperReady: boolean
  paperPreparationError: string
  setPaperPreparationAttempt: Dispatch<SetStateAction<number>>
  enabledAssets: SealAssetVersion[]
  layers: SealLayer[]
  pdfUrl: string
  selectedLayer: SealLayer | null
  selectedLayerId: string | null
  selectedLayerWidth: number
  updateLayer: (id: string, patch: Partial<SealLayer>, groupPatch?: boolean) => void
  removeSelectedLayer: () => void
  placeDroppedTool: (input: PdfWorkspaceDropInput) => void
  setActivePreviewPageIndex: Dispatch<SetStateAction<number>>
  setPageSizes: Dispatch<SetStateAction<PageSizeMillimeters[]>>
  setSelectedLayerId: Dispatch<SetStateAction<string | null>>
  taskAttachments: (record: SealCaseRecord) => SealCaseRecord[]
  caseForm: { sealReason: string; }
  setCaseForm: Dispatch<SetStateAction<{ sealReason: string; }>>
  uploadProofFile: (file: File | undefined) => Promise<void>
  approvalProofUrl: string
  activeApprovalProofFileName: string
  stampRequirementsNeedReview: boolean
  missingRequiredStamps: string[]
  requiredStampNames: string[]
  canVerifyStampRequirements: boolean
  verifyingStampCaseId: string
  verifyCurrentStampRequirements: () => Promise<void>
  stampVerificationError: { caseId: string; message: string; } | null
  addNormalLayer: (approvedAsset?: SealAssetVersion) => void
  addConsecutiveLayerGroup: (approvedAsset?: SealAssetVersion) => void
  assetKind: SealAssetKind
  setAssetKind: Dispatch<SetStateAction<SealAssetKind>>
  selectedAssetId: string
  selectAssetForTool: (assetVersionId: string) => void
  canPlaceTools: boolean
  dragTool: (tool: PdfWorkspaceDropTool, event: DragEvent<HTMLButtonElement>) => void
  addSignatureLayer: () => void
  addDate: () => void
  batchStampRequirementsBlocked: boolean
  canCloseTask: (record: SealCaseRecord) => boolean
  startClosingTask: (record: SealCaseRecord) => void
  saveCurrentFeishuAttachmentFromFooter: () => Promise<void>
  canFinalizeCases: boolean
  approvedStampsBlocked: boolean
  completeCurrentFeishuAttachment: () => Promise<void>
  finalizeCurrentFeishuBatch: () => Promise<void>
}

export function WorkbenchView({
  activeCase,
  activeFeishuBatch,
  layersDirty,
  isSaving,
  switchFeishuBatchAttachment,
  paperGeometryReady,
  pageSizes,
  activePreviewPageIndex,
  activeSourceFileName,
  canCreateCases,
  localDraftFiles,
  previewSourceFile,
  setError,
  deleteCurrentUpload,
  paperReady,
  paperPreparationError,
  setPaperPreparationAttempt,
  enabledAssets,
  layers,
  pdfUrl,
  selectedLayer,
  selectedLayerId,
  selectedLayerWidth,
  updateLayer,
  removeSelectedLayer,
  placeDroppedTool,
  setActivePreviewPageIndex,
  setPageSizes,
  setSelectedLayerId,
  taskAttachments,
  caseForm,
  setCaseForm,
  uploadProofFile,
  approvalProofUrl,
  activeApprovalProofFileName,
  stampRequirementsNeedReview,
  missingRequiredStamps,
  requiredStampNames,
  canVerifyStampRequirements,
  verifyingStampCaseId,
  verifyCurrentStampRequirements,
  stampVerificationError,
  addNormalLayer,
  addConsecutiveLayerGroup,
  assetKind,
  setAssetKind,
  selectedAssetId,
  selectAssetForTool,
  canPlaceTools,
  dragTool,
  addSignatureLayer,
  addDate,
  batchStampRequirementsBlocked,
  canCloseTask,
  startClosingTask,
  saveCurrentFeishuAttachmentFromFooter,
  canFinalizeCases,
  approvedStampsBlocked,
  completeCurrentFeishuAttachment,
  finalizeCurrentFeishuBatch
}: WorkbenchViewProps) {
  const [mobilePane, setMobilePane] = useState<'canvas' | 'tools'>('canvas')
  const isReeditingArchived = activeCase?.status === 'archived'
  const showFeishuBatchControls = Boolean(!isReeditingArchived && activeCase?.source === 'feishu' && activeFeishuBatch)
  return (
          <section
            aria-label="Seal 工作台"
            className={`seal-workbench${showFeishuBatchControls ? ' seal-workbench--feishu-batch' : ''}`}
            data-mobile-pane={mobilePane}
          >
            {showFeishuBatchControls && activeFeishuBatch && activeCase ? (
              <FeishuBatchAttachmentSelector
                activeCaseId={activeCase.id}
                attachments={activeFeishuBatch.attachments}
                dirty={layersDirty}
                disabled={isSaving}
                onSelect={(caseId) => void switchFeishuBatchAttachment(caseId)}
              />
            ) : null}
            <div aria-label="用印工作台视图切换" className="seal-workbench-mobile-tabs" role="tablist">
              <button
                aria-selected={mobilePane === 'canvas'}
                className={mobilePane === 'canvas' ? 'seal-workbench-mobile-tab seal-workbench-mobile-tab--active' : 'seal-workbench-mobile-tab'}
                role="tab"
                type="button"
                onClick={() => setMobilePane('canvas')}
              >
                PDF 盖章页{layers.length ? ` (${layers.length})` : ''}
              </button>
              <button
                aria-selected={mobilePane === 'tools'}
                className={mobilePane === 'tools' ? 'seal-workbench-mobile-tab seal-workbench-mobile-tab--active' : 'seal-workbench-mobile-tab'}
                role="tab"
                type="button"
                onClick={() => setMobilePane('tools')}
              >
                用印工具与信息
              </button>
            </div>
            <section aria-label="PDF 预览用印" className="pdf-panel panel" id="seal-pdf-workspace" role="region">
              <div className="panel-heading">
                <div>
                  <h2>PDF 预览用印</h2>
                </div>
                {paperGeometryReady && pageSizes[activePreviewPageIndex] ? (
                  <span aria-label="当前纸张尺寸" className="muted">A4，{Math.round(pageSizes[activePreviewPageIndex].widthMm)} × {Math.round(pageSizes[activePreviewPageIndex].heightMm)}mm</span>
                ) : null}
              </div>
              {isReeditingArchived ? (
                <div className="upload-strip">
                  <FileText size={14} />
                  {activeCase?.companyName ? <strong>{activeCase.companyName}</strong> : null}
                  <span className="upload-strip__filename">{activeSourceFileName}</span>
                  <span className="muted">历史记录重调模式：基于原文件调整盖章位置，不允许上传或替换文件</span>
                </div>
              ) : activeCase?.source === 'feishu' ? (
                <div className="upload-strip">
                  <FileText size={14} />
                  <strong>{activeCase.companyName || '未命名公司主体'}</strong>
                  <span className="upload-strip__filename">{activeSourceFileName}</span>
                  <span className="muted">附件来自飞书审批，不能替换</span>
                </div>
              ) : canCreateCases ? (
              <div className="upload-strip">
                <FileInput
                  accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/png,image/jpeg"
                  className="source-file-input"
                  disabled={isSaving}
                  file={localDraftFiles.sourceFile}
                  instruction="选择、拖拽或粘贴合同文件"
                  label="合同文件"
                  placeholder={activeSourceFileName || '尚未选择合同文件'}
                  onFileSelect={(file) => void previewSourceFile(file ?? undefined)}
                  onReject={setError}
                />
                {activeSourceFileName ? (
                  <Button
                    aria-label="删除当前合同"
                    variant="danger-subtle"
                    icon={<Trash2 aria-hidden="true" size={13} />}
                    disabled={isSaving}
                    onClick={() => void deleteCurrentUpload('source-file')}
                  >
                    删除当前合同
                  </Button>
                ) : null}
              </div>
              ) : null}
              {Array.isArray(activeCase?.summaryJson?.workingPaperResizedLayerIds) && activeCase.summaryJson.workingPaperResizedLayerIds.length > 0 ? (
                <p role="status">超出 A4 的旧印章已缩小，请确认尺寸与位置。</p>
              ) : null}
              {!paperReady && !localDraftFiles.sourcePreviewUrl ? paperPreparationError
                ? <ErrorState title="纸张尺寸校准失败" message={paperPreparationError} action={<Button onClick={() => setPaperPreparationAttempt((value) => value + 1)}>重试</Button>} />
                : <LoadingState motif="document" message="正在校准纸张尺寸" /> : <PdfWorkspace
                assets={enabledAssets}
                layers={layers}
                pdfUrl={pdfUrl}
                selectedLayer={selectedLayer}
                selectedLayerId={selectedLayerId}
                selectedLayerWidth={selectedLayerWidth}
                onChangeLayer={updateLayer}
                onChangeSelectedLayerText={(text) => {
                  if (selectedLayer) updateLayer(selectedLayer.id, { text })
                }}
                onDeleteSelectedLayer={removeSelectedLayer}
                onDropTool={placeDroppedTool}
                onActivePageChange={setActivePreviewPageIndex}
                onPageSizesChange={setPageSizes}
                onSelectLayer={setSelectedLayerId}
              />}
            </section>

            <ScrollArea as="aside" className="workspace-side-panel-scroll-area" viewportClassName="workspace-side-panel panel" aria-label="操作细节">
              {activeCase?.source === 'feishu' ? (
                <section className="side-panel-section">
                  <div className="panel-heading"><h2>飞书审批信息</h2><HelpTip content="申请信息和附件来自已通过的飞书审批，仅供核对。" label="飞书审批信息说明" /></div>
                  <dl className="feishu-approval-summary">
                    <div><dt>用印事由</dt><dd>{activeCase.sealReason || '-'}</dd></div>
                    <div><dt>公司主体</dt><dd>{activeCase.companyName || '-'}</dd></div>
                    {!activeFeishuBatch ? <div><dt>审批附件</dt><dd><TaskAttachmentNames attachments={taskAttachments(activeCase)} /></dd></div> : null}
                    <div><dt>审批编号</dt><dd>{activeCase.feishuInstanceCode || '-'}{activeCase.feishuInstanceCode ? <CopyButton iconOnly label="复制审批编号" value={activeCase.feishuInstanceCode} /> : null}</dd></div>
                    {Array.isArray(activeCase.summaryJson?.offlineStampOptionIds) && activeCase.summaryJson.offlineStampOptionIds.length > 0 ? (
                      <div><dt>线下用章</dt><dd>另有 {activeCase.summaryJson.offlineStampOptionIds.length} 项未进入 Seal，仍需按飞书审批在线下办理，不代表已完成。</dd></div>
                    ) : null}
                  </dl>
                  {activeFeishuBatch ? (
                    <div className="feishu-batch-summary">
                      <strong>批次进度</strong>
                      <span>已完成 {activeFeishuBatch.completedCount} / {activeFeishuBatch.totalCount} 个附件</span>
                      <p>{activeFeishuBatch.allCompleted ? '所有附件已确认，可批量归档并输出独立 PDF。' : '完成当前附件后会自动进入下一份待处理文件。'}</p>
                    </div>
                  ) : null}
                </section>
              ) : isReeditingArchived && activeCase ? (
                <section className="side-panel-section">
                  <div className="panel-heading">
                    <h2>历史用印信息</h2>
                    <HelpTip content="历史记录重调模式仅允许调整盖章位置并重新导出，原文件、审批截图与用印信息不可修改。" label="历史用印信息说明" />
                  </div>
                  <dl className="feishu-approval-summary">
                    <div><dt>用印事由</dt><dd>{activeCase.sealReason || activeCase.title || '-'}</dd></div>
                    <div><dt>原合同文件</dt><dd>{activeSourceFileName || '-'}</dd></div>
                    {approvalProofUrl ? (
                      <div>
                        <dt>OA 审批截图</dt>
                        <dd>
                          <a className="archive-proof-link" href={approvalProofUrl} rel="noreferrer" target="_blank">
                            <img alt="OA 审批截图预览" src={approvalProofUrl} />
                          </a>
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                </section>
              ) : (
                <section className="side-panel-section">
                  <div className="panel-heading">
                    <h2>用印信息</h2>
                  </div>
                  <div className="case-create-form">
                    <label>
                      用印标题与事由
                      <TextAreaControl
                        aria-label="用印标题与事由"
                        placeholder="例如：客户年度采购协议，审批完成后需加盖合同章"
                        required
                        rows={3}
                        value={caseForm.sealReason}
                        onChange={(event) => setCaseForm({ sealReason: event.target.value })}
                      />
                    </label>
                    <HelpTip content="第一行会作为草稿箱和归档记录标题。" label="用印标题与事由说明" />
                  </div>
                </section>
              )}

              {!isReeditingArchived && activeCase?.source !== 'feishu' && canCreateCases ? (
              <section className="side-panel-section">
                <div className="panel-heading">
                  <h2>OA 审批截图</h2>
                </div>
                <div className="proof-dropzone">
                  <FileInput
                    accept="image/png,image/jpeg,image/webp"
                    disabled={isSaving}
                    file={localDraftFiles.approvalProofFile}
                    instruction="选择、拖拽或粘贴图片"
                    label="OA 审批截图"
                    placeholder="尚未选择图片"
                    onFileSelect={(file) => void uploadProofFile(file ?? undefined)}
                    onReject={setError}
                  />
                  {approvalProofUrl ? (
                    <figure className="proof-preview">
                      <img alt="OA 审批截图预览" src={approvalProofUrl} />
                      <div className="proof-preview__meta">
                        <figcaption>{activeApprovalProofFileName}</figcaption>
                        <Button
                          aria-label="删除 OA 审批截图"
                          variant="danger-subtle"
                          icon={<Trash2 aria-hidden="true" size={13} />}
                          disabled={isSaving}
                          onClick={() => void deleteCurrentUpload('approval-proof')}
                        >
                          删除
                        </Button>
                      </div>
                    </figure>
                  ) : (
                    <span className="file-status">尚未上传 OA 截图</span>
                  )}
                </div>
              </section>
              ) : null}

              <section className="side-panel-section">
                  <div className="panel-heading">
                    <h2>用印工具</h2>
                    {activeCase?.source === 'feishu' ? <HelpTip content="选择普通章或骑缝章后，可在文件中移动并调整大小、角度。" label="用印工具说明" /> : null}
                  </div>
                {activeCase?.source === 'feishu' ? (
                  <div className="tool-section approved-stamp-tools">
                    <p className="field-hint">审批指定印章只能用于本任务。</p>
                    {stampRequirementsNeedReview ? <p role="alert">此任务的审批用章要求待核验，暂不能完成或归档。</p>
                      : missingRequiredStamps.length > 0 ? <p role="status">当前附件待盖：{requiredStampNames.join('、')}</p>
                      : (activeCase.requiredStampAssetIds?.length ?? 0) > 0 ? <p role="status">当前附件已盖齐审批要求的电子印章。</p> : null}
                    {canVerifyStampRequirements ? <Button
                      disabled={isSaving || Boolean(verifyingStampCaseId)} onClick={() => void verifyCurrentStampRequirements()}
                    >{verifyingStampCaseId === activeCase.id ? '正在核验…' : '核验审批用章'}</Button> : null}
                    {stampRequirementsNeedReview && !canVerifyStampRequirements ? <p>请联系管理员核验审批用章。</p> : null}
                    {stampVerificationError?.caseId === activeCase.id ? <p role="alert">{stampVerificationError.message}</p> : null}
                    {enabledAssets.length > 0 ? enabledAssets.map((asset) => (
                      <div className="approved-stamp-tool" key={asset.id}>
                        <strong>{asset.name}</strong>
                        <div className="button-grid">
                          <Button
                            aria-label={`添加普通章 ${asset.name}`}
                            disabled={!paperGeometryReady}
                            icon={<Stamp size={14} />}
                            onClick={() => { addNormalLayer(asset); setMobilePane('canvas') }}
                          >
                            普通盖章
                          </Button>
                          <Button
                            aria-label={`添加骑缝章 ${asset.name}`}
                            disabled={!paperGeometryReady}
                            icon={<PanelLeft size={14} />}
                            onClick={() => { addConsecutiveLayerGroup(asset); setMobilePane('canvas') }}
                          >
                            骑缝章
                          </Button>
                        </div>
                      </div>
                    )) : <p role="alert" className="muted">当前任务没有可用的审批印章，无法继续用印。请联系管理员检查公司与印章映射。</p>}
                  </div>
                ) : (
                <div className="tool-section">
                  <SelectField ariaLabel="素材类型" label="素材类型" options={[{ value: 'stamp', label: '印章' }, { value: 'signature', label: '签名' }]} sortOptions={false} value={assetKind} onChange={(value) => setAssetKind(value as SealAssetVersion['kind'])} />
                  <SelectField ariaLabel="选择素材" label="选择素材" options={enabledAssets.filter((asset) => asset.kind === assetKind).map((asset) => ({ value: asset.id, label: asset.name }))} sortOptions={false} value={selectedAssetId} onChange={selectAssetForTool} />
                  <div className="button-grid">
                    <Button
                      draggable
                      disabled={!canPlaceTools || !selectPreferredAsset(enabledAssets, 'stamp')}
                      icon={<Stamp size={14} />}
                      title="拖到 PDF 或点击放置"
                      onClick={() => { addNormalLayer(); setMobilePane('canvas') }}
                      onDragStart={(event) => dragTool('normal-stamp', event)}
                    >
                      普通盖章
                    </Button>
                    <Button disabled={!canPlaceTools || !selectPreferredAsset(enabledAssets, 'stamp')} icon={<PanelLeft size={14} />} onClick={() => { addConsecutiveLayerGroup(); setMobilePane('canvas') }}>
                      骑缝章
                    </Button>
                    <Button
                      draggable
                      disabled={!canPlaceTools || !selectPreferredAsset(enabledAssets, 'signature')}
                      icon={<PenLine size={14} />}
                      title="拖到 PDF 或点击放置"
                      onClick={() => { addSignatureLayer(); setMobilePane('canvas') }}
                      onDragStart={(event) => dragTool('signature', event)}
                    >
                      放置签名
                    </Button>
                    <Button disabled={!canPlaceTools} draggable icon={<FileText size={14} />} title="拖到 PDF 或点击放置" onClick={() => { addDate(); setMobilePane('canvas') }} onDragStart={(event) => dragTool('date', event)}>
                      日期
                    </Button>
                  </div>
                </div>
                )}
              </section>
            </ScrollArea>
            {showFeishuBatchControls && activeFeishuBatch && activeCase ? (
              <section className="feishu-batch-footer" aria-label="飞书附件批量操作">
                <div>
                  <strong>已完成 {activeFeishuBatch.completedCount} / {activeFeishuBatch.totalCount} 个附件</strong>
                  <span>{batchStampRequirementsBlocked ? '仍有附件未满足审批用章要求' : activeFeishuBatch.allCompleted ? '全部确认后统一归档' : '请逐份确认用印位置'}</span>
                </div>
                <div className="feishu-batch-footer__actions">
                  {canCloseTask(activeCase) ? <Button variant="danger-subtle" disabled={isSaving} icon={<CircleX size={14} />} onClick={() => startClosingTask(activeCase)}>关闭任务</Button> : null}
                  <Button disabled={isSaving || !layersDirty} icon={<Save size={15} />} onClick={() => void saveCurrentFeishuAttachmentFromFooter()} loading={isSaving}>
                    保存当前附件
                  </Button>
                  <Button
                    disabled={isSaving || activeCase.status === 'archived' || layers.length === 0 || !canFinalizeCases || approvedStampsBlocked}
                    icon={<CheckCircle2 size={15} />}
                    onClick={() => void completeCurrentFeishuAttachment()}
                  >
                    完成当前附件并继续
                  </Button>
                  <Button
                    disabled={isSaving || batchStampRequirementsBlocked || layersDirty || !activeFeishuBatch.allCompleted || !activeFeishuBatch.canFinalize || !canFinalizeCases}
                    icon={<Archive size={15} />}
                    loading={isSaving}
                    variant="primary"
                    onClick={() => void finalizeCurrentFeishuBatch()}
                  >
                    批量归档并输出 {activeFeishuBatch.totalCount} 个 PDF
                  </Button>
                </div>
              </section>
            ) : null}
          </section>
  )
}
