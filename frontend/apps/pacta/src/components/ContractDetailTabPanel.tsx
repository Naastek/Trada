import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Archive,
  Coins,
  Download,
  Eye,
  FileText,
  FolderKanban,
  GitBranch,
  Pencil,
  Receipt,
  RefreshCw,
  Save,
  Truck,
  X,
} from 'lucide-react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { stripDuplicateSpecificationSuffix } from '@trada/formdesk-domain/productDisplay'
import { Checkbox } from '@trada/ui/checkbox'
import { Button, CopyButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { PageActions, TableActions } from '@trada/ui/layout'
import { EmptyState, ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions, Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import {
  ContractEntryForm,
  createContractEditorApi,
  formStateFromContract,
  type ContractEditorBootstrap,
  type ContractEditorContract,
  type ContractEditorFileRecord,
  type ContractFormState,
} from '../../../../integrations/contractEntry'
import {
  DOCUMENT_NATURE_OPTIONS,
  formatMoneyAmount,
  PRICE_OPTIONS,
  TAX_OPTIONS,
} from '../../../../integrations/contractEntry/model'
import { api, SESSION_EXPIRED_EVENT, toast } from '../api'
import { getDispatchesCache } from '../dataCache'
import type { OrderEntryLaunch } from '../draftLaunch'
import type {
  PactaActor,
  PactaContractOrderItem,
  PactaContractProductProgress,
  PactaContractSummary,
  PactaDispatchBatch,
  PactaTargetFinanceStatusBundle,
} from '../types'
import { formatBoxQty, formatQtyPair, formatTonQty } from '../utils/format'
import {
  canSubmitInvoices,
  ORDER_INVOICE_MICRO_STATUS_META,
  ORDER_SETTLEMENT_MICRO_STATUS_META,
  resolveOrderFinanceMicroStatus,
} from '../utils/invoiceSubmission'
import { FulfillmentLineageModal, type FulfillmentLineageRequest } from './fulfillmentLineage/FulfillmentLineageModal'
import { InvoiceSubmissionModal, type InvoiceSubmissionModalRequest } from './InvoiceSubmissionModal'

type QuotaStatusKey = 'normal' | 'low' | 'over' | 'framework'

function classifyQuotaStatus(p: PactaContractProductProgress): QuotaStatusKey {
  if (p.isFrameworkUnlimited || p.agreedQuantity == null) return 'framework'
  if ((p.remainingAvailableQty ?? 0) < 0) return 'over'
  if (p.agreedQuantity > 0 && (p.remainingAvailableQty ?? 0) / p.agreedQuantity <= 0.15) return 'low'
  return 'normal'
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.ceil(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function directionLabel(kind: string): string {
  if (kind === 'sale') return '销售合同'
  if (kind === 'purchase') return '采购合同'
  if (kind === 'transport') return '运输合同'
  if (kind === 'tripartite') return '三方协议'
  return '其他合同'
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export interface ContractDetailTabPanelProps {
  active?: boolean
  actionsSlot?: HTMLElement | null
  actor?: PactaActor | null
  allContracts?: ReadonlyArray<PactaContractSummary>
  contractId: string
  summary: PactaContractSummary | null
  initialEditMode?: boolean
  onConsumeInitialEditMode?: () => void
  onOpenDeal?: (dealId: string) => void
  onOpenOtherCosts?: () => void
  onOpenDispatchBatch: (batchId: string) => void
  onLaunchOrderEntry: (launch: OrderEntryLaunch) => void
  onOpenContractTab: (contractId: string) => void
  onCancelBatch: (batchId: string, batchCode: string) => Promise<void>
  onContractMetadataLoaded?: (contract: ContractEditorContract) => void
  onDirtyChange?: (dirty: boolean) => void
  onInvoiceSubmitted?: () => void
  onDataChanged: () => void
}

export function ContractDetailTabPanel({
  active = true,
  actionsSlot = null,
  actor = null,
  allContracts = [],
  contractId,
  summary,
  initialEditMode = false,
  onConsumeInitialEditMode,
  onOpenDeal,
  onOpenOtherCosts,
  onOpenDispatchBatch,
  onLaunchOrderEntry,
  onOpenContractTab,
  onCancelBatch,
  onContractMetadataLoaded,
  onDirtyChange,
  onInvoiceSubmitted,
  onDataChanged,
}: ContractDetailTabPanelProps) {
  const editorApi = useMemo(
    () => createContractEditorApi(TRADA_API_BASE_PATHS.pacta, SESSION_EXPIRED_EVENT),
    [],
  )
  const formId = useId()
  const readOnlyPreview = isReadOnlyPreviewActive()
  const { confirm, confirmDialog } = useConfirmDialog()

  const [bootstrap, setBootstrap] = useState<ContractEditorBootstrap | null>(null)
  const [detailContract, setDetailContract] = useState<ContractEditorContract | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(true)
  const [detailError, setDetailError] = useState('')

  const [editMode, setEditMode] = useState(Boolean(initialEditMode))
  const [editForm, setEditForm] = useState<ContractFormState | null>(null)
  const [baselineSnapshot, setBaselineSnapshot] = useState('')
  const [saving, setSaving] = useState(false)
  const [productOrderFilter, setProductOrderFilter] = useState<string>('all')
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(null)
  const [archiveModalOpen, setArchiveModalOpen] = useState(false)
  const [archiveIdleChildren, setArchiveIdleChildren] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [batches, setBatches] = useState<PactaDispatchBatch[]>(() => getDispatchesCache('all').read()?.batches ?? [])
  const [invoiceModalRequest, setInvoiceModalRequest] = useState<InvoiceSubmissionModalRequest | null>(null)
  const [lineageRequest, setLineageRequest] = useState<FulfillmentLineageRequest | null>(null)

  const onContractMetadataLoadedRef = useRef(onContractMetadataLoaded)
  useEffect(() => {
    onContractMetadataLoadedRef.current = onContractMetadataLoaded
  }, [onContractMetadataLoaded])

  const onDirtyChangeRef = useRef(onDirtyChange)
  useEffect(() => {
    onDirtyChangeRef.current = onDirtyChange
  }, [onDirtyChange])

  const onConsumeInitialEditModeRef = useRef(onConsumeInitialEditMode)
  useEffect(() => {
    onConsumeInitialEditModeRef.current = onConsumeInitialEditMode
  }, [onConsumeInitialEditMode])

  const loadDetail = useCallback(async () => {
    setLoadingDetail(true)
    setDetailError('')
    try {
      const [bootData, contractRes, dispatchRes] = await Promise.all([
        editorApi.bootstrap(),
        editorApi.getContract(contractId),
        api.listDispatches({ stage: 'all' }).catch(() => null),
      ])
      setBootstrap(bootData)
      setDetailContract(contractRes.contract)
      onContractMetadataLoadedRef.current?.(contractRes.contract)
      if (dispatchRes?.batches) {
        getDispatchesCache('all').write(dispatchRes)
        setBatches(dispatchRes.batches)
      }
    } catch (cause) {
      setDetailError(cause instanceof Error ? cause.message : '加载合同详情失败')
    } finally {
      setLoadingDetail(false)
    }
  }, [editorApi, contractId])

  useEffect(() => {
    void loadDetail()
  }, [loadDetail])

  // Sync external request to enter edit mode (e.g. clicking "编辑合同" from the main table)
  useEffect(() => {
    if (!initialEditMode) return
    setEditMode(true)
    onConsumeInitialEditModeRef.current?.()
  }, [initialEditMode])

  // Initialize controlled edit form whenever entering edit mode with a loaded contract
  useEffect(() => {
    if (!editMode || !detailContract) {
      setEditForm(null)
      setBaselineSnapshot('')
      return
    }
    const initial = formStateFromContract(detailContract)
    setEditForm(initial)
    setBaselineSnapshot(JSON.stringify(initial))
  }, [editMode, detailContract])

  const isDirty = useMemo(() => {
    if (!editMode || !editForm || !baselineSnapshot) return false
    return JSON.stringify(editForm) !== baselineSnapshot
  }, [editMode, editForm, baselineSnapshot])

  const prevDirtyRef = useRef<boolean | null>(null)
  useEffect(() => {
    if (prevDirtyRef.current !== isDirty) {
      prevDirtyRef.current = isDirty
      onDirtyChangeRef.current?.(isDirty)
    }
  }, [isDirty])

  useEffect(() => () => {
    onDirtyChangeRef.current?.(false)
  }, [])

  const canEdit = !readOnlyPreview && Boolean(bootstrap?.permissions.canEdit)
  const canSubmitInvoice = !readOnlyPreview && (actor ? canSubmitInvoices(actor) : true)

  const financeStatusByLineId = useMemo(() => {
    const map = new Map<string, PactaTargetFinanceStatusBundle>()
    for (const batch of batches) {
      for (const line of batch.lines) {
        if (line.financeStatus) map.set(line.id, line.financeStatus)
      }
    }
    return map
  }, [batches])

  const handleExitEditMode = async () => {
    if (isDirty) {
      const ok = await confirm({
        title: '放弃未保存的合同修改？',
        message: '当前合同编辑内容尚未保存，退出编辑将还原为已保存版本。',
        confirmLabel: '放弃修改',
      })
      if (!ok) return
    }
    setEditMode(false)
  }

  const handleConfirmArchive = async () => {
    setArchiving(true)
    try {
      const res = await editorApi.archiveContract(contractId, {
        expectedVersion: detailContract?.version,
        archiveIdleChildren,
      })
      const extra =
        res.archivedChildIds.length > 0
          ? `，同时归档了 ${res.archivedChildIds.length} 份空闲子单`
          : ''
      const skipped =
        res.skippedActiveChildIds.length > 0
          ? `（已保留 ${res.skippedActiveChildIds.length} 份仍在履约的子单）`
          : ''
      toast(`合同 ${res.contract.code} 已归档${extra}${skipped}`)
      setArchiveModalOpen(false)
      setArchiveIdleChildren(false)
      await loadDetail()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : '合同归档失败', 'error')
    } finally {
      setArchiving(false)
    }
  }

  const handleDownloadAttachment = async (file: ContractEditorFileRecord) => {
    setDownloadingFileId(file.id)
    try {
      const blob = await editorApi.downloadAttachment(file.id, false)
      triggerBlobDownload(blob, file.fileName)
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : '下载合同附件失败', 'error')
    } finally {
      setDownloadingFileId((cur) => (cur === file.id ? null : cur))
    }
  }

  const handleLaunch = (productId?: string, primaryAction: 'order' | 'dispatch' = 'dispatch') => {
    const kind = summary?.contractKind ?? detailContract?.contractKind
    if (kind === 'purchase') {
      onLaunchOrderEntry({
        mode: 'from_purchase',
        purchaseContractId: contractId,
        productId: productId || undefined,
        primaryAction,
      })
    } else {
      onLaunchOrderEntry({
        mode: 'from_sale',
        saleContractId: contractId,
        productId: productId || undefined,
        primaryAction,
      })
    }
  }

  const resolvedTitle =
    summary?.title ||
    detailContract?.title ||
    summary?.code ||
    detailContract?.code ||
    '合同详情'
  const resolvedCode = summary?.code || detailContract?.code || ''
  const resolvedKind = summary?.contractKind || detailContract?.contractKind || 'sale'
  const resolvedNature = summary?.documentNature || detailContract?.documentNature || 'formal'
  const resolvedStatus = summary?.status || detailContract?.status || 'active'
  const resolvedEffective = summary?.effectiveDate ?? detailContract?.effectiveDate ?? null
  const resolvedExpiry = summary?.expiryDate ?? detailContract?.expiryDate ?? null

  const ownEntityNames = useMemo(() => {
    if (summary?.ownEntityNames?.length) return summary.ownEntityNames
    if (!detailContract || !bootstrap) return []
    return detailContract.ownEntityIds
      .map((id) => bootstrap.entities.find((e) => e.id === id)?.name)
      .filter((n): n is string => Boolean(n))
  }, [summary, detailContract, bootstrap])

  const counterpartyNames = useMemo(() => {
    if (summary?.counterpartyEntityNames?.length) return summary.counterpartyEntityNames
    if (!detailContract || !bootstrap) return []
    return detailContract.counterpartyEntityIds
      .map((id) => bootstrap.entities.find((e) => e.id === id)?.name)
      .filter((n): n is string => Boolean(n))
  }, [summary, detailContract, bootstrap])

  const customerGroupName = useMemo(() => {
    if (summary?.customerGroupName) return summary.customerGroupName
    if (!detailContract?.customerGroupId || !bootstrap) return null
    return bootstrap.groups.find((g) => g.id === detailContract.customerGroupId)?.name ?? null
  }, [summary, detailContract, bootstrap])

  const natureLabel =
    DOCUMENT_NATURE_OPTIONS.find((o) => o.value === resolvedNature)?.label ?? resolvedNature
  const taxBasisLabel =
    TAX_OPTIONS.find((o) => o.value === detailContract?.taxBasis)?.label ?? null
  const priceBasisLabel =
    PRICE_OPTIONS.find((o) => o.value === detailContract?.priceBasis)?.label ?? null

  const productProgress = summary?.productProgress ?? []
  const allOrders = useMemo(() => summary?.orders ?? [], [summary?.orders])
  const filteredOrders = useMemo(() => {
    if (productOrderFilter === 'all') return allOrders
    return allOrders.filter((o) => o.productId === productOrderFilter)
  }, [allOrders, productOrderFilter])

  const isFrameworkContract = resolvedNature === 'framework'
  const isOverrideAddendum = (summary?.addendumMode ?? detailContract?.addendumMode) === 'override'
  const canLaunchOrder =
    (resolvedKind === 'sale' || resolvedKind === 'purchase') &&
    !isFrameworkContract &&
    !isOverrideAddendum

  const headerActions = editMode ? (
    <PageActions>
      <Button
        type="submit"
        form={formId}
        variant="primary"
        icon={<Save size={14} aria-hidden="true" />}
        loading={saving}
        loadingLabel="正在保存…"
      >
        保存合同修改
      </Button>
      <Button disabled={saving} icon={<X size={14} aria-hidden="true" />} onClick={() => void handleExitEditMode()}>
        取消编辑
      </Button>
    </PageActions>
  ) : (
    <PageActions>
      {canLaunchOrder ? (
        <Button
          variant="primary"
          icon={<Truck size={14} aria-hidden="true" />}
          onClick={() => handleLaunch(productProgress[0]?.productId, 'dispatch')}
        >
          提货、送货、制单
        </Button>
      ) : null}
      {isFrameworkContract ? (
        <MicroStatus tone="neutral" indicator="none">
          框架合同不可直接提货，请在子订单中发起履约
        </MicroStatus>
      ) : null}
      {onOpenOtherCosts && resolvedStatus === 'active' ? (
        <Button icon={<Coins size={14} aria-hidden="true" />} onClick={onOpenOtherCosts}>
          登记业务费用
        </Button>
      ) : null}
      {resolvedStatus === 'active' ? (
        <Button
          icon={<Receipt size={14} aria-hidden="true" />}
          disabled={!canSubmitInvoice}
          onClick={() =>
            setInvoiceModalRequest({
              mode: 'create',
              title: `提交关联发票 · ${resolvedCode || resolvedTitle}`,
              initialKind: resolvedKind === 'purchase' ? 'purchase_invoice' : 'sale_invoice',
              initialLinks: [{ linkKind: 'folio_contract', targetId: contractId }],
            })
          }
        >
          提交关联发票
        </Button>
      ) : null}
      {canEdit ? (
        <Button icon={<Pencil size={14} aria-hidden="true" />} onClick={() => setEditMode(true)}>
          编辑合同
        </Button>
      ) : null}
      {canEdit && resolvedStatus === 'active' ? (
        <Button icon={<Archive size={14} aria-hidden="true" />} onClick={() => setArchiveModalOpen(true)}>
          归档合同
        </Button>
      ) : null}
      <Button
        icon={<GitBranch size={14} aria-hidden="true" />}
        onClick={() =>
          setLineageRequest({
            rootKind: 'folio_contract',
            rootId: contractId,
            title: resolvedCode || resolvedTitle,
          })
        }
      >
        查看履约链路
      </Button>
      <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadDetail()}>
        刷新
      </Button>
    </PageActions>
  )

  return (
    <>
      {active && actionsSlot ? createPortal(headerActions, actionsSlot) : null}
      <Page title={resolvedTitle} action={actionsSlot ? undefined : headerActions}>
      {editMode ? (
        <section className="panel pacta-contract-detail__editor-panel">
          {loadingDetail && !detailContract ? (
            <LoadingState motif="document" message="正在加载合同编辑表单…" />
          ) : detailError || !bootstrap || !detailContract || !editForm ? (
            <ErrorState
              message={detailError || '无法加载合同编辑表单'}
              action={<Button onClick={() => void loadDetail()}>重试</Button>}
            />
          ) : (
            <ContractEntryForm
              key={`${detailContract.id}:${detailContract.version}`}
              api={editorApi}
              bootstrap={bootstrap}
              existingContract={detailContract}
              formState={editForm}
              onFormStateChange={(updater) =>
                setEditForm((prev) => (typeof updater === 'function' ? (prev ? updater(prev) : prev) : updater))
              }
              readOnly={!canEdit}
              formId={formId}
              hideFooter
              onSavingChange={setSaving}
              onOpenDuplicateContract={(dup) => onOpenContractTab(dup.id)}
              onSaved={(saved) => {
                toast(`已保存合同 ${saved.code}`)
                setDetailContract(saved)
                setEditMode(false)
                onContractMetadataLoaded?.(saved)
                onDataChanged()
              }}
            />
          )}
        </section>
      ) : (
        <>
          {/* 1. 合同头与关联概览 */}
          <section className="panel pacta-contract-detail__overview">
            <div className="pacta-contract-detail__head-meta">
              {resolvedCode ? (
                <span className="pacta-code-inline">
                  <span className="pacta-row-code">{resolvedCode}</span>
                  <CopyButton iconOnly label={`复制合同号 ${resolvedCode}`} value={resolvedCode} />
                </span>
              ) : null}
              <span
                className={`pacta-kind-label ${
                  resolvedKind === 'sale'
                    ? 'pacta-kind-label--sale'
                    : resolvedKind === 'purchase'
                      ? 'pacta-kind-label--purchase'
                      : ''
                }`}
              >
                {directionLabel(resolvedKind)}
              </span>
              <MicroStatus tone="neutral" indicator="none">{natureLabel}</MicroStatus>
              <MicroStatus tone={resolvedStatus === 'active' ? 'ok' : 'neutral'}>
                {resolvedStatus === 'active' ? '有效' : '已归档'}
              </MicroStatus>
              {summary?.dealId ? (
                <button
                  type="button"
                  className="pacta-contract-chip"
                  onClick={() => onOpenDeal?.(summary.dealId!)}
                  title="查看所属合同归组"
                >
                  <FolderKanban size={13} aria-hidden="true" />
                  <span>归组：{summary.dealName || summary.dealCode || summary.dealId}</span>
                </button>
              ) : null}
            </div>

            {detailError && !summary ? (
              <ErrorState
                message={detailError}
                action={<Button onClick={() => void loadDetail()}>重试</Button>}
              />
            ) : (
              <dl className="pacta-contract-detail__grid">
                <div>
                  <dt>合同名称</dt>
                  <dd>{summary?.title || detailContract?.title || '—'}</dd>
                </div>
                <div>
                  <dt>我方主体</dt>
                  <dd>{ownEntityNames.join('、') || '—'}</dd>
                </div>
                <div>
                  <dt>签约相对方</dt>
                  <dd>{counterpartyNames.join('、') || '—'}</dd>
                </div>
                <div>
                  <dt>往来集团</dt>
                  <dd>{customerGroupName || '—'}</dd>
                </div>
                <div>
                  <dt>有效期</dt>
                  <dd>
                    {resolvedEffective || '—'} ~ {resolvedExpiry || '长期'}
                  </dd>
                </div>
                <div>
                  <dt>签订日期</dt>
                  <dd>{detailContract?.signedDate || '—'}</dd>
                </div>
                <div>
                  <dt>合同总额</dt>
                  <dd>
                    {detailContract?.totalAmount != null
                      ? formatMoneyAmount(detailContract.totalAmount, detailContract.currency)
                      : '—'}
                  </dd>
                </div>
                <div>
                  <dt>商务条款</dt>
                  <dd>
                    {[
                      taxBasisLabel,
                      detailContract?.tradeTerm || priceBasisLabel,
                      detailContract?.paymentDays != null ? `账期 ${detailContract.paymentDays} 天` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || '—'}
                  </dd>
                </div>
              </dl>
            )}

            {detailContract?.notes ? (
              <div className="pacta-contract-detail__notes">
                <span className="pacta-cell-secondary">备注</span>
                <p>{detailContract.notes}</p>
              </div>
            ) : null}

            <div className="pacta-contract-lineage-strip">
              <div className="pacta-contract-lineage-strip__summary">
                <GitBranch size={14} aria-hidden="true" />
                <span>
                  履约协同进度：{summary?.summary ? `共 ${summary.summary.totalOrderLines} 笔订单行 · 待提 ${summary.summary.pendingPickupLines} · 在途 ${summary.summary.pickedUpInTransitLines} · 实收 ${summary.summary.receivedLines}` : '点击展开查看上下游零金额全链路'}
                </span>
              </div>
              <TextAction
                icon={<GitBranch size={13} aria-hidden="true" />}
                onClick={() =>
                  setLineageRequest({
                    rootKind: 'folio_contract',
                    rootId: contractId,
                    title: resolvedCode || resolvedTitle,
                  })
                }
              >
                展开履约链路图
              </TextAction>
            </div>

            <div className="pacta-contract-detail__attachments">
              <div className="pacta-contract-detail__subhead">
                <h3>合同原件附件</h3>
                {loadingDetail && !detailContract ? (
                  <span className="pacta-cell-secondary">加载中…</span>
                ) : (
                  <span className="pacta-cell-secondary">
                    {detailContract?.files.length ? `共 ${detailContract.files.length} 个文件` : '暂无附件'}
                  </span>
                )}
              </div>
              {detailContract?.files.length ? (
                <ul className="pacta-contract-detail__file-list">
                  {detailContract.files.map((file) => (
                    <li key={file.id} className="pacta-contract-detail__file-item">
                      <div className="pacta-contract-detail__file-meta">
                        <FileText size={15} aria-hidden="true" />
                        <span className="pacta-cell-primary">{file.fileName}</span>
                        <span className="pacta-cell-secondary">{formatByteSize(file.byteSize)}</span>
                      </div>
                      <TableActions>
                        <TextAction
                          icon={<Eye size={13} aria-hidden="true" />}
                          onClick={() => window.open(editorApi.attachmentUrl(file.id, true), '_blank', 'noopener,noreferrer')}
                        >
                          预览
                        </TextAction>
                        <TextAction
                          muted
                          disabled={downloadingFileId === file.id}
                          icon={<Download size={13} aria-hidden="true" />}
                          onClick={() => void handleDownloadAttachment(file)}
                        >
                          {downloadingFileId === file.id ? '下载中…' : '下载'}
                        </TextAction>
                      </TableActions>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </section>

          {/* 1.5 框架合同三段式额度汇总（总上限 / 子单已签承诺 / 实际已履约） */}
          {isFrameworkContract && summary?.frameworkRollup ? (
            <Panel
              title="框架额度三段式进度"
              hint={`已挂载 ${summary.frameworkRollup.childCount} 份子合同/执行单`}
            >
              {summary.frameworkRollup.byProduct.length === 0 ? (
                <EmptyState title="暂无产品额度明细" message="可在子订单挂载后自动统计子单承诺量与实际履约量。" />
              ) : (
                <div style={{ display: 'grid', gap: 10 }}>
                  {summary.frameworkRollup.byProduct.map((bp) => {
                    const matchedProd = productProgress.find((p) => p.productId === bp.productId)
                    const unit = matchedProd?.agreedUnit || matchedProd?.packageUnit || '箱'
                    const cap = bp.capQty
                    const committedPct = cap && cap > 0 ? Math.min(100, Math.round((bp.committedByChildrenQty / cap) * 100)) : 0
                    const fulfilledPct = cap && cap > 0 ? Math.min(100, Math.round((bp.fulfilledViaChildrenQty / cap) * 100)) : 0
                    return (
                      <div
                        key={bp.productId}
                        style={{
                          display: 'grid',
                          gap: 6,
                          padding: '8px 0',
                          borderBottom: '1px solid var(--color-divider)',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 13 }}>
                          <strong>{matchedProd?.productName || bp.productId}</strong>
                          <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--color-text-secondary)' }}>
                            总上限：{cap != null ? formatBoxQty(cap, unit) : '未设上限（开放式框架）'} ·
                            子单已签承诺：<strong>{formatBoxQty(bp.committedByChildrenQty, unit)}</strong> ·
                            实际已履约：<strong>{formatBoxQty(bp.fulfilledViaChildrenQty, unit)}</strong>
                            {bp.isOverCommitted ? (
                              <strong style={{ color: 'var(--color-danger)', marginLeft: 8 }}>
                                已超签 {formatBoxQty(Math.abs(bp.remainingCapQty ?? 0), unit)}
                              </strong>
                            ) : bp.remainingCapQty != null ? (
                              <span style={{ marginLeft: 8 }}>剩余可签 {formatBoxQty(bp.remainingCapQty, unit)}</span>
                            ) : null}
                          </span>
                        </div>
                        {cap != null && cap > 0 ? (
                          <div
                            className="pacta-quota-track"
                            style={{ position: 'relative', height: 8 }}
                            aria-label="框架三段式进度条"
                          >
                            <div
                              className={`pacta-quota-fill${bp.isOverCommitted ? ' pacta-quota-fill--over' : ''}`}
                              style={{ width: `${committedPct}%`, opacity: 0.45 }}
                            />
                            <div
                              className="pacta-quota-fill"
                              style={{ position: 'absolute', inset: 0, width: `${fulfilledPct}%` }}
                            />
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}
            </Panel>
          ) : null}

          {/* 2. 约定产品与余量进度 */}
          <Panel title="约定产品与余量进度" hint={`共 ${productProgress.length} 项产品`}>
            {productProgress.length === 0 ? (
              <EmptyState title="未登记约定产品" message="点击右上角「编辑合同」可补充合同约定产品与数量。" />
            ) : (
              <DataTable<PactaContractProductProgress>
                tableId="pacta.contract_detail_products"
                viewMode="compact"
                ariaLabel="合同约定产品与余量进度"
                rows={productProgress}
                rowKey={(item) => item.quotaId || item.productId}
                stickyFirstColumn
                columns={[
                  {
                    key: 'product',
                    title: '产品与规格',
                    width: 'wide-content',
                    pixelWidth: 220,
                    required: true,
                    getValue: (item) => `${stripDuplicateSpecificationSuffix(item.productName, item.productSpec)} ${item.productSpec ?? ''}`.trim(),
                    render: (item) => (
                      <div className="pacta-cell-stack">
                        <span className="pacta-cell-primary">
                          {stripDuplicateSpecificationSuffix(item.productName, item.productSpec)}
                        </span>
                        {item.productSpec ? <span className="pacta-cell-secondary">{item.productSpec}</span> : null}
                      </div>
                    ),
                  },
                  {
                    key: 'agreed',
                    title: '约定总量',
                    width: 'quantity',
                    pixelWidth: 140,
                    numeric: true,
                    render: (item) => {
                      const unit = item.agreedUnit || item.packageUnit || '箱'
                      if (item.isFrameworkUnlimited || item.agreedQuantity == null) {
                        return <MicroStatus tone="neutral" indicator="none">框架不限量</MicroStatus>
                      }
                      return (
                        <div className="pacta-cell-stack">
                          <span>{formatBoxQty(item.agreedQuantity, unit)}</span>
                          {item.agreedQtyTon != null ? (
                            <span className="pacta-cell-secondary">{formatTonQty(item.agreedQtyTon)}</span>
                          ) : null}
                        </div>
                      )
                    },
                  },
                  {
                    key: 'inTransit',
                    title: '在途待收',
                    width: 'quantity',
                    pixelWidth: 184,
                    numeric: true,
                    render: (item) => {
                      const unit = item.agreedUnit || item.packageUnit || '箱'
                      return (
                        <div className="pacta-cell-stack">
                          <span>{formatQtyPair(item.inTransitPendingBoxQty, item.inTransitPendingTon, unit)}</span>
                          <span className="pacta-cell-secondary">
                            待排 {item.orderedPendingPickupBoxQty} · 在途 {item.pickedUpInTransitBoxQty}
                          </span>
                        </div>
                      )
                    },
                  },
                  {
                    key: 'received',
                    title: '已实收',
                    width: 'quantity',
                    pixelWidth: 152,
                    numeric: true,
                    render: (item) => {
                      const unit = item.agreedUnit || item.packageUnit || '箱'
                      return formatQtyPair(item.receivedBoxQty, item.receivedTon, unit)
                    },
                  },
                  {
                    key: 'remaining',
                    title: '剩余可用',
                    width: 'content',
                    pixelWidth: 172,
                    numeric: true,
                    render: (item) => {
                      const quotaStatus = classifyQuotaStatus(item)
                      const unit = item.agreedUnit || item.packageUnit || '箱'
                      const committed = item.inTransitPendingBoxQty + item.receivedBoxQty + item.closedVarianceBoxQty
                      const ratio =
                        item.agreedQuantity && item.agreedQuantity > 0
                          ? Math.min(100, Math.round((committed / item.agreedQuantity) * 100))
                          : 0
                      if (item.isFrameworkUnlimited || item.remainingAvailableQty == null) {
                        return (
                          <span className="pacta-cell-secondary">
                            已执行 {formatBoxQty(committed, unit)}
                          </span>
                        )
                      }
                      return (
                        <div className="pacta-quota-bar">
                          <span
                            className={
                              quotaStatus === 'over'
                                ? 'pacta-remaining-over'
                                : quotaStatus === 'low'
                                  ? 'pacta-remaining-warn'
                                  : undefined
                            }
                          >
                            {item.remainingAvailableQty < 0
                              ? `超发 ${formatBoxQty(Math.abs(item.remainingAvailableQty), unit)}`
                              : formatBoxQty(item.remainingAvailableQty, unit)}
                            {item.remainingAvailableTon != null
                              ? ` (${formatTonQty(item.remainingAvailableTon, { withUnit: false })}t)`
                              : ''}
                          </span>
                          <div className="pacta-quota-track" aria-hidden="true">
                            <div
                              className={`pacta-quota-fill${
                                quotaStatus === 'over'
                                  ? ' pacta-quota-fill--over'
                                  : quotaStatus === 'low'
                                    ? ' pacta-quota-fill--warn'
                                    : ''
                              }`}
                              style={{ width: `${ratio}%` }}
                            />
                          </div>
                        </div>
                      )
                    },
                  },
                  ...(canLaunchOrder
                    ? ([
                        {
                          key: 'actions',
                          title: '操作',
                          width: 'actions',
                          pixelWidth: 148,
                          align: 'right' as const,
                          resizable: false,
                          render: (item: PactaContractProductProgress) => (
                            <TableActions>
                              <TextAction
                                icon={<Truck size={13} aria-hidden="true" />}
                                onClick={() => handleLaunch(item.productId, 'dispatch')}
                              >
                                提货、送货、制单
                              </TextAction>
                            </TableActions>
                          ),
                        },
                      ] satisfies DataTableColumn<PactaContractProductProgress>[])
                    : []),
                ] satisfies DataTableColumn<PactaContractProductProgress>[]}
              />
            )}
          </Panel>

          {/* 3. 本合同履约批次明细 */}
          <Panel
            title="本合同履约批次明细"
            hint={productProgress.length <= 1 ? `共 ${allOrders.length} 条履约记录` : undefined}
            actions={
              productProgress.length > 1 ? (
                <SegmentedControl
                  ariaLabel="按产品筛选履约批次"
                  value={productOrderFilter}
                  onChange={setProductOrderFilter}
                  options={[
                    { value: 'all', label: `全部产品（${allOrders.length}）` },
                    ...productProgress.map((p) => ({
                      value: p.productId,
                      label: stripDuplicateSpecificationSuffix(p.productName, p.productSpec),
                    })),
                  ]}
                />
              ) : undefined
            }
          >
            <DataTable<PactaContractOrderItem>
              tableId="pacta.contract_detail_orders"
              viewMode="compact"
              ariaLabel="合同履约订单明细"
              rows={filteredOrders}
              rowKey={(order) => order.allocationId}
              stickyFirstColumn
              emptyTitle="该合同下暂无履约订单"
              columns={[
                {
                  key: 'batchCode',
                  title: '批次号',
                  width: 'identity',
                  pixelWidth: 168,
                  required: true,
                  getValue: (order) => order.batchCode,
                  render: (order) => (
                    <div className="pacta-cell-stack">
                      <span className="pacta-code-inline">
                        <span className="pacta-row-code">{order.batchCode}</span>
                        <CopyButton iconOnly label={`复制批次号 ${order.batchCode}`} value={order.batchCode} />
                      </span>
                      {order.allocationMode === 'cross_contract_split' ? (
                        <MicroStatus tone="warning">跨合同拆分</MicroStatus>
                      ) : null}
                    </div>
                  ),
                },
                {
                  key: 'product',
                  title: '产品',
                  width: 'content',
                  pixelWidth: 160,
                  render: (order) => (
                    <div className="pacta-cell-stack">
                      <span>{stripDuplicateSpecificationSuffix(order.productName, order.productSpec)}</span>
                      {order.productSpec ? <span className="pacta-cell-secondary">{order.productSpec}</span> : null}
                    </div>
                  ),
                },
                {
                  key: 'status',
                  title: '状态',
                  width: 'status',
                  pixelWidth: 112,
                  render: (order) => {
                    const isRejected =
                      order.receiptStatus === 'rejected' ||
                      (order.receiptStatus === 'received_with_variance' &&
                        (order.lineReceivedBoxQty ?? order.allocatedReceivedBoxQty) === 0)
                    const isPartialReceipt =
                      order.receiptStatus === 'partial_receipt' ||
                      ((order.receiptStatus === 'partial_return' ||
                        (order.receiptStatus === 'received_with_variance' && !isRejected)) &&
                        order.returnDisposition === 'damaged_loss')
                    const isPartialReturn =
                      !isPartialReceipt &&
                      (order.receiptStatus === 'partial_return' ||
                        (order.receiptStatus === 'received_with_variance' && !isRejected))
                    return (
                      <MicroStatus
                        tone={
                          order.receiptStatus === 'received'
                            ? 'ok'
                            : isPartialReceipt || isPartialReturn
                              ? 'warning'
                              : isRejected
                                ? 'danger'
                                : order.pickupStatus === 'picked_up'
                                  ? 'info'
                                  : 'neutral'
                        }
                      >
                        {order.receiptStatus === 'received'
                          ? '足额实收'
                          : isPartialReceipt
                            ? `部分签收 (短少 ${order.varianceBoxQty ?? 0} ${order.packageUnit})`
                            : isPartialReturn
                              ? `部分退货 (退 ${order.varianceBoxQty ?? 0} ${order.packageUnit})`
                              : isRejected
                                ? '整单拒收'
                                : order.pickupStatus === 'picked_up'
                                  ? '在途待收'
                                  : '待排车'}
                      </MicroStatus>
                    )
                  },
                },
                {
                  key: 'invoiceStatus',
                  title: '开票状态',
                  width: 'status',
                  pixelWidth: 108,
                  render: (order) => {
                    const micro = resolveOrderFinanceMicroStatus(
                      order.contractDirection,
                      financeStatusByLineId.get(order.fulfillmentLineId),
                    )
                    const meta = ORDER_INVOICE_MICRO_STATUS_META[micro.invoiceStatus]
                    return <MicroStatus tone={meta.tone}>{meta.label}</MicroStatus>
                  },
                },
                {
                  key: 'settlementStatus',
                  title: '收付状态',
                  width: 'status',
                  pixelWidth: 108,
                  render: (order) => {
                    const micro = resolveOrderFinanceMicroStatus(
                      order.contractDirection,
                      financeStatusByLineId.get(order.fulfillmentLineId),
                    )
                    const meta = ORDER_SETTLEMENT_MICRO_STATUS_META[micro.settlementStatus]
                    return <MicroStatus tone={meta.tone}>{meta.label}</MicroStatus>
                  },
                },
                {
                  key: 'dates',
                  title: '日期（下单 / 提货 / 到货）',
                  width: 'date',
                  pixelWidth: 196,
                  render: (order) => (
                    <span className="pacta-cell-secondary">
                      {order.orderDate || '—'} / {order.pickupDate || '—'} / {order.arrivalDate || '—'}
                    </span>
                  ),
                },
                {
                  key: 'warehouses',
                  title: '发货大仓 → 收货仓',
                  width: 'content',
                  pixelWidth: 176,
                  render: (order) =>
                    `${order.shipFromWarehouseName || '待定仓库'} → ${order.shipToLocationName || order.destinationCity || '—'}`,
                },
                {
                  key: 'vehicle',
                  title: '车牌',
                  width: 'content',
                  pixelWidth: 108,
                  render: (order) => order.vehicleNumber || '待排车',
                },
                {
                  key: 'orderedQty',
                  title: '订单量',
                  width: 'quantity',
                  pixelWidth: 104,
                  numeric: true,
                  render: (order) => `${order.allocatedOrderedBoxQty} ${order.packageUnit}`,
                },
                {
                  key: 'pickupQty',
                  title: '提货量',
                  width: 'quantity',
                  pixelWidth: 104,
                  numeric: true,
                  render: (order) =>
                    order.allocatedPickupBoxQty != null ? `${order.allocatedPickupBoxQty} ${order.packageUnit}` : '—',
                },
                {
                  key: 'receivedQty',
                  title: '实收量',
                  width: 'quantity',
                  pixelWidth: 104,
                  numeric: true,
                  render: (order) =>
                    order.allocatedReceivedBoxQty != null ? `${order.allocatedReceivedBoxQty} ${order.packageUnit}` : '—',
                },
                {
                  key: 'actions',
                  title: '操作',
                  width: 'actions',
                  pixelWidth: 212,
                  align: 'right',
                  resizable: false,
                  render: (order) => (
                    <TableActions>
                      {order.pickupStatus === 'pending_pickup' ? (
                        <TextAction
                          icon={<Truck size={13} aria-hidden="true" />}
                          onClick={() => onOpenDispatchBatch(order.dispatchBatchId)}
                        >
                          排车制单
                        </TextAction>
                      ) : null}
                      <TextAction
                        icon={<Receipt size={13} aria-hidden="true" />}
                        disabled={!canSubmitInvoice}
                        onClick={() =>
                          setInvoiceModalRequest({
                            mode: 'create',
                            title: `提交关联发票 · ${order.batchCode}`,
                            initialKind: order.contractDirection === 'purchase' ? 'purchase_invoice' : 'sale_invoice',
                            initialLinks: [{ linkKind: 'fulfillment_line', targetId: order.fulfillmentLineId }],
                          })
                        }
                      >
                        提交发票
                      </TextAction>
                      <TextAction
                        danger
                        onClick={() => void onCancelBatch(order.dispatchBatchId, order.batchCode)}
                      >
                        作废
                      </TextAction>
                    </TableActions>
                  ),
                },
              ] satisfies DataTableColumn<PactaContractOrderItem>[]}
            />
          </Panel>
        </>
      )}

      {confirmDialog}
      <Modal
        open={archiveModalOpen}
        title="归档合同"
        onClose={() => {
          if (!archiving) setArchiveModalOpen(false)
        }}
        footer={
          <ModalActions>
            <Button disabled={archiving} onClick={() => setArchiveModalOpen(false)}>取消</Button>
            <Button
              variant="primary"
              loading={archiving}
              loadingLabel="正在归档…"
              onClick={() => void handleConfirmArchive()}
            >
              确认归档
            </Button>
          </ModalActions>
        }
      >
        <div style={{ display: 'grid', gap: 12, fontSize: 13 }}>
          <p style={{ margin: 0 }}>
            归档后，<strong>{resolvedCode}</strong> 将不再允许新挂子合同或发起新提货；已在途履约与历史财务记录不受影响。
          </p>
          <Checkbox
            checked={archiveIdleChildren}
            disabled={archiving}
            onCheckedChange={setArchiveIdleChildren}
          >
            连同本合同下「无在途履约」的空闲子单一并归档（有在途履约的子单将自动保留活跃）
          </Checkbox>
        </div>
      </Modal>
      <InvoiceSubmissionModal
        request={invoiceModalRequest}
        actor={actor}
        contracts={allContracts.length ? allContracts : summary ? [summary] : []}
        batches={batches}
        onClose={() => setInvoiceModalRequest(null)}
        onSubmitted={() => {
          onInvoiceSubmitted?.()
          onDataChanged()
        }}
      />
      <FulfillmentLineageModal
        request={lineageRequest}
        onClose={() => setLineageRequest(null)}
        onOpenContract={onOpenContractTab}
        onOpenDispatchBatch={onOpenDispatchBatch}
      />
    </Page>
    </>
  )
}
